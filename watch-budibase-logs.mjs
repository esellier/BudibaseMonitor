import "dotenv/config";
import Docker from "dockerode";
import { PassThrough } from "stream";
import split2 from "split2";
import fetch from "node-fetch";
import nodemailer from "nodemailer";

/*
	====================================================
	Configuration
	====================================================
*/

const docker = new Docker({ socketPath: "/var/run/docker.sock" });

const COMPOSE_PROJECT = process.env.COMPOSE_PROJECT;
const COMPOSE_SERVICES = (process.env.COMPOSE_SERVICES || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const PM2_MODE =
  String(process.env.PM2_MODE || "false").toLowerCase() === "true";

const LOG_LEVEL = process.env.LOG_LEVEL || "info";

const WINDOW_MS = Number(process.env.WINDOW_MS || 120000);
const THRESHOLD = Number(process.env.THRESHOLD || 3);
const COOLDOWN_MS = Number(process.env.COOLDOWN_MS || 180000);

const HEARTBEAT_MS = Number(process.env.HEARTBEAT_MS || 60000);
const SILENCE_ALERT_MS = Number(process.env.SILENCE_ALERT_MS || 0);

const DOCKER_HEALTHCHECK_MS = Number(
  process.env.DOCKER_HEALTHCHECK_MS || 30000,
);
const DOCKER_DOWN_COOLDOWN_MS = Number(
  process.env.DOCKER_DOWN_COOLDOWN_MS || 300000,
);

const RESTART_WINDOW_MS = Number(process.env.RESTART_WINDOW_MS || 300000);
const RESTART_THRESHOLD = Number(process.env.RESTART_THRESHOLD || 5);
const RESTART_COOLDOWN_MS = Number(process.env.RESTART_COOLDOWN_MS || 600000);

/*
	====================================================
	Log content rules
	====================================================
*/

const LOG_RULES = [
  {
    name: "ERROR",
    regex: /\b(error|exception|fatal)\b/i,
    severity: "high",
  },
  {
    name: "DB",
    regex: /ECONNREFUSED|Mongo(Network)?Error|SequelizeConnectionError/i,
    severity: "high",
  },
  {
    name: "HTTP_5XX",
    regex: /\s(500|502|503|504)\s/,
    severity: "medium",
  },
];

const logRuleBuckets = new Map(); // key = container::rule -> timestamps
const logRuleLastAlert = new Map();

/*
	====================================================
	Service profiles
	====================================================
*/

const SERVICE_PROFILES = {
  "app-service": { watchLogs: true, watchRestartLoop: true, severity: "high" },
  "worker-service": {
    watchLogs: true,
    watchRestartLoop: true,
    severity: "high",
  },
  "proxy-service": {
    watchLogs: true,
    watchRestartLoop: true,
    severity: "high",
  },

  "couchdb-service": {
    watchLogs: true,
    watchRestartLoop: true,
    severity: "high",
  },
  "redis-service": {
    watchLogs: true,
    watchRestartLoop: true,
    severity: "high",
  },
  "minio-service": {
    watchLogs: true,
    watchRestartLoop: true,
    severity: "medium",
  },

  "watchtower-service": {
    watchLogs: false,
    watchRestartLoop: true,
    severity: "info",
  },
};

const DEFAULT_PROFILE = {
  watchLogs: true,
  watchRestartLoop: true,
  severity: "medium",
};

function profileForService(service) {
  return SERVICE_PROFILES[service] || DEFAULT_PROFILE;
}

/*
	====================================================
	Utilities
	====================================================
*/

function log(level, ...args) {
  const levels = ["debug", "info", "warn", "error"];
  if (levels.indexOf(level) >= levels.indexOf(LOG_LEVEL)) {
    console[level === "debug" ? "log" : level](...args);
  }
}

function nowMs() {
  return Date.now();
}

function shortId(id) {
  return (id || "").slice(0, 12);
}

function serviceOfListEntry(c) {
  return (c.Labels || {})["com.docker.compose.service"] || "";
}

function serviceOfInspect(inspected) {
  return (inspected?.Config?.Labels || {})["com.docker.compose.service"] || "";
}

function isWatchedContainerFromList(c) {
  const labels = c.Labels || {};
  if (labels["com.docker.compose.project"] !== COMPOSE_PROJECT) return false;
  if (COMPOSE_SERVICES.length > 0) {
    return COMPOSE_SERVICES.includes(labels["com.docker.compose.service"]);
  }
  return true;
}

/*
	====================================================
	Notifications
	====================================================
*/

async function notifyByEmail(subject, message) {
  if (!process.env.ALERT_TO_EMAIL?.length) return;
  const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: process.env.SMTP_PORT,
    secure: process.env.SMTP_SECURE,
    auth: {
      user: process.env.SMTP_USER, // contact@ecotrajets.fr
      pass: process.env.SMTP_PASS,
    },
    logger: false,
    debug: false,
    tls: { servername: "ssl0.ovh.net" },
  });

  const to = process.env.ALERT_TO_EMAIL;
  const text = message;
  const html = `<html><body><strong>${message}</strong></body></html>`;
  await transporter.sendMail({
    from: `"${process.env.MAIL_FROM_NAME}" <${process.env.MAIL_FROM_ADDR}>`,
    envelope: { from: process.env.SMTP_USER, to },
    to,
    subject,
    text,
    html,
  });
}

async function notifyBySlack(subject, message) {
  if (!process.env.SLACK_URL?.length) return;
  const os = require("os");

  const { SlackWebhookClient } = require("messaging-api-slack");
  const channelUrl = process.env.SLACK_URL;
  const client = new SlackWebhookClient({
    url: channelUrl,
  });

  function postMessage(client, message, ...args) {
    let m = message;
    if (args) {
      for (let arg of args) {
        switch (typeof arg) {
          case "string":
            m += "\n************************\n" + arg;
            break;
          case "object":
            try {
              m += "\n************************\n" + JSON.stringify(arg, " ", 4);
            } catch (e) {
              console.error("notify - cannot stringify object", arg, e);
              if (typeof arg.toString === "function")
                m += "\n************************\n" + arg.toString();
            }
            break;
          default:
            try {
              m += "\n************************\n" + arg;
            } catch (e) {
              console.error("notify - cannot convert arg as string", arg, e);
            }
            break;
        }
      }
    }
    return client.sendText(m);
    client.attachments(...args);
  }

  return postMessage(client, message, ...args);
}

async function notify(subject, message) {
  log("warn", subject);
  log("warn", message);
  await notifyByEmail(subject, message);
  await notifyBySlack(subject, message);
}

/*
	====================================================
	Global activity counters (heartbeat)
	====================================================
*/

let startedAt = nowMs();
let lastActivityAt = nowMs();
let totalLogsSeen = 0;
let totalEventsSeen = 0;
let totalAlertsSent = 0;

/*
	====================================================
	Docker health monitoring
	====================================================
*/

let dockerDownSince = null;
let dockerDownLastAlert = 0;

async function dockerHealthLoop() {
  try {
    await docker.ping();
    if (dockerDownSince !== null) {
      log("warn", "Docker is reachable again");
      dockerDownSince = null;
    }
  } catch (e) {
    if (dockerDownSince === null) dockerDownSince = nowMs();
    if (nowMs() - dockerDownLastAlert > DOCKER_DOWN_COOLDOWN_MS) {
      dockerDownLastAlert = nowMs();
      await notify("Docker unreachable", String(e));
      if (PM2_MODE) process.exit(1);
    }
  }
  setTimeout(dockerHealthLoop, DOCKER_HEALTHCHECK_MS);
}

/*
	====================================================
	Log watching
	====================================================
*/

const attachedContainers = new Set();

async function watchContainer(containerInfo) {
  if (attachedContainers.has(containerInfo.Id)) return;

  const container = docker.getContainer(containerInfo.Id);
  const name = (containerInfo.Names?.[0] || containerInfo.Id).replace(
    /^\//,
    "",
  );

  let svc = containerInfo.Service;
  if (!svc) {
    try {
      const inspected = await container.inspect();
      svc = serviceOfInspect(inspected);
    } catch {
      svc = "";
    }
  }

  const prof = profileForService(svc);
  if (!prof.watchLogs) {
    log("debug", `Skipping logs for ${name} (${svc})`);
    return;
  }

  attachedContainers.add(containerInfo.Id);

  const stream = await container.logs({
    follow: true,
    stdout: true,
    stderr: true,
    timestamps: true,
    tail: 200,
  });

  // Docker multiplexes stdout/stderr into a single stream for non-TTY containers.
  // We must demux it before splitting into lines and applying regex rules.
  const out = new PassThrough();
  const err = new PassThrough();
  container.modem.demuxStream(stream, out, err);

  const handleLine = async (line, source) => {
    const text = line.toString("utf8");
    log("debug", `[raw] ${JSON.stringify(text)}`);

    lastActivityAt = nowMs();
    totalLogsSeen++;

    const t = nowMs();

    // Optional debug to confirm what we really read:
    // log("debug", `[raw ${source}] ${text}`);

    for (const rule of LOG_RULES) {
      if (!rule.regex.test(text)) continue;

      const key = `${containerInfo.Id}::${rule.name}`;
      const arr = logRuleBuckets.get(key) || [];
      arr.push(t);

      const cutoff = t - WINDOW_MS;
      while (arr.length && arr[0] < cutoff) arr.shift();
      logRuleBuckets.set(key, arr);

      if (arr.length < THRESHOLD) continue;

      const last = logRuleLastAlert.get(key) || 0;
      if (t - last < COOLDOWN_MS) continue;

      logRuleLastAlert.set(key, t);
      totalAlertsSent++;

      await notify(
        `Log alert [${rule.severity.toUpperCase()}] ${rule.name}`,
        `Project: ${COMPOSE_PROJECT}
Container: ${name}
Service: ${svc}
Stream: ${source}
Rule: ${rule.name}
Hits: ${arr.length} in ${Math.round(WINDOW_MS / 1000)}s

Sample:
${text}`,
      );
    }
  };

  out.pipe(split2()).on("data", (line) => handleLine(line, "stdout"));
  err.pipe(split2()).on("data", (line) => handleLine(line, "stderr"));

  // Recommended: detect stream issues (docker restart, etc.)
  stream.on("error", (e) => {
    log("error", `Docker logs stream error for ${name}:`, e);
    if (PM2_MODE) process.exit(1);
  });
  stream.on("end", () => {
    log("warn", `Docker logs stream ended for ${name} (docker restart?)`);
    if (PM2_MODE) process.exit(1);
  });

  log(
    "info",
    `Watching logs: ${name} (${shortId(containerInfo.Id)}) service=${svc}`,
  );
}

/*
	===================================================
	Docker events / restart loop detection
	====================================================
*/

const restartBuckets = new Map();
const restartLastAlert = new Map();

function pushRestart(name, t) {
  const arr = restartBuckets.get(name) || [];
  arr.push(t);
  const cutoff = t - RESTART_WINDOW_MS;
  while (arr.length && arr[0] < cutoff) arr.shift();
  restartBuckets.set(name, arr);
  return arr.length;
}

async function startDockerEventWatcher() {
  const events = await docker.getEvents();

  events.pipe(split2()).on("data", async (buf) => {
    try {
      const ev = JSON.parse(buf.toString("utf8"));
      if (ev.Type !== "container") return;

      const inspected = await docker.getContainer(ev.id).inspect();
      const labels = inspected.Config?.Labels || {};

      if (labels["com.docker.compose.project"] !== COMPOSE_PROJECT) return;
      if (
        COMPOSE_SERVICES.length > 0 &&
        !COMPOSE_SERVICES.includes(labels["com.docker.compose.service"])
      )
        return;

      lastActivityAt = nowMs();
      totalEventsSeen++;

      const name = (inspected.Name || ev.id).replace(/^\//, "");
      const svc = serviceOfInspect(inspected);
      const prof = profileForService(svc);

      if (
        prof.watchRestartLoop &&
        ["start", "restart", "die", "oom"].includes(ev.Action)
      ) {
        const count = pushRestart(name, nowMs());
        if (
          count >= RESTART_THRESHOLD &&
          nowMs() - (restartLastAlert.get(name) || 0) > RESTART_COOLDOWN_MS
        ) {
          restartLastAlert.set(name, nowMs());
          totalAlertsSent++;

          await notify(
            "Restart loop detected",
            `Container=${name} Service=${svc} Count=${count}`,
          );
        }
      }

      if (["start", "restart"].includes(ev.Action)) {
        await watchContainer({ Id: ev.id, Names: [name], Service: svc });
      }
    } catch {}
  });

  events.on("error", (e) => {
    log("error", "Docker events stream error:", e);
    if (PM2_MODE) process.exit(1);
  });

  events.on("end", () => {
    log("warn", "Docker events stream ended");
    if (PM2_MODE) process.exit(1);
  });
}

/*
	====================================================
	Heartbeat
	====================================================
*/

function heartbeatLoop() {
  const idle = Math.round((nowMs() - lastActivityAt) / 1000);
  log(
    "info",
    `[heartbeat] monitored=${attachedContainers.size} logs=${totalLogsSeen} events=${totalEventsSeen} alerts=${totalAlertsSent} idle=${idle}s`,
  );

  if (SILENCE_ALERT_MS > 0 && nowMs() - lastActivityAt > SILENCE_ALERT_MS) {
    notify("Watcher inactivity", `No activity for ${idle}s`);
  }

  setTimeout(heartbeatLoop, HEARTBEAT_MS);
}

/*
	====================================================
	Main
	====================================================
*/

async function main() {
  if (!COMPOSE_PROJECT) throw new Error("COMPOSE_PROJECT is required");

  log("info", `Loaded LOG_RULES: ${LOG_RULES.length}`);
  for (const r of LOG_RULES) {
    log("info", ` - ${r.name} sev=${r.severity} regex=${r.raw || r.regex}`);
  }

  const containers = await docker.listContainers({ all: false });
  const watched = containers.filter(isWatchedContainerFromList);

  log(
    "info",
    `Detected ${watched.length} container(s) for project=${COMPOSE_PROJECT}`,
  );
  for (const c of watched) {
    const name = (c.Names?.[0] || "").replace(/^\//, "");
    const svc = serviceOfListEntry(c);
    const prof = profileForService(svc);
    log(
      "info",
      ` - ${name} (${shortId(c.Id)}) service=${svc} logs=${prof.watchLogs}`,
    );
  }

  for (const c of watched) {
    await watchContainer(c);
  }

  dockerHealthLoop();
  startDockerEventWatcher();
  heartbeatLoop();

  log("info", "Budibase Docker watcher started");
}

main().catch((e) => {
  log("error", e);
  if (PM2_MODE) process.exit(1);
});
