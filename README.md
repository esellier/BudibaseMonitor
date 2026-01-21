Budibase Docker Log Watcher

A lightweight, production-ready Docker log watcher for Budibase deployments.
It monitors Docker logs and events, detects anomalies (errors, restart loops, Docker outages), and sends alerts via Slack and email.

Designed to work without modifying Budibase docker-compose files, and fully compatible with PM2.

⸻

✨ Features
	•	📦 Automatic discovery of Budibase containers
	•	Based on com.docker.compose.project
	•	No hard-coded container names
	•	📜 Real Docker log monitoring
	•	Correct handling of Docker multiplexed log streams
	•	Works exactly like docker logs
	•	🚨 Alerting
	•	Log-based rules (ERROR, DB, HTTP 5XX, …)
	•	Restart loop detection (via docker events)
	•	Docker daemon unreachable detection
	•	🔕 Anti-spam protection
	•	Thresholds
	•	Time windows
	•	Cooldowns
	•	💓 Heartbeat
	•	Periodic status log: activity, logs seen, alerts sent
	•	🔁 Resilient
	•	PM2 optional
	•	Auto-restart friendly
	•	🧪 Safe testing
	•	Dedicated ephemeral Docker test container
	•	No impact on Budibase

⸻

🧱 Architecture

Docker Engine
 ├─ Budibase containers (apps, worker, proxy, couchdb, redis, minio…)\ 
 ├─ Docker events stream\
 └─ Docker logs stream\
        ↓\
watch-budibase-logs.mjs\
        ↓\
Rules engine\
        ↓\
Slack / Email notifications\


⸻

⚙️ Requirements
	•	Linux host
	•	Docker
	•	Node.js ≥ 18
	•	Optional: PM2
	•	User running the watcher must be:
	•	root, or
	•	a member of the docker group

⸻

📁 Project structure

.
├─ watch-budibase-logs.mjs
├─ ecosystem.config.cjs        # optional (PM2)
├─ .env.example
└─ README.md


⸻

🔐 Permissions (important)

Docker logs are read from:

/var/run/docker.sock

Ensure the user running the watcher belongs to the docker group:

sudo usermod -aG docker <user>

Then restart the session or PM2 service.

⸻

📦 Installation

git clone https://github.com/<your-org>/budibase-docker-log-watcher.git
cd budibase-docker-log-watcher
npm install


⸻

🧪 Configuration

Create a .env file:

# Budibase Docker Compose project name
COMPOSE_PROJECT=budi

# Optional: restrict monitored services
# COMPOSE_SERVICES=app-service,worker-service,proxy-service

# Enable PM2 integration
PM2_MODE=true

# Log rules
THRESHOLD=3
WINDOW_MS=120000
COOLDOWN_MS=600000

# Restart loop detection
RESTART_THRESHOLD=5
RESTART_WINDOW_MS=300000
RESTART_COOLDOWN_MS=600000

# Heartbeat
HEARTBEAT_MS=60000
SILENCE_ALERT_MS=0

# Docker health
DOCKER_HEALTHCHECK_MS=30000
DOCKER_DOWN_COOLDOWN_MS=300000

# Logging
LOG_LEVEL=info


⸻

🚀 Run manually

node watch-budibase-logs.mjs


⸻

🔁 Run with PM2 (recommended)

pm2 start ecosystem.config.cjs
pm2 save
pm2 startup

If you ever change Docker group permissions:

sudo systemctl restart pm2-<user>


⸻

🚨 Alert rules

Rules are evaluated against real Docker logs.

Default rules include:
	•	ERROR
	•	Database connectivity errors (ECONNREFUSED, Mongo, Sequelize…)
	•	HTTP 5xx

Alerts trigger when:
	•	THRESHOLD hits occur
	•	within WINDOW_MS
	•	and outside COOLDOWN_MS

⸻

🔄 Restart loop detection

Based on Docker events:
	•	start
	•	restart
	•	die
	•	oom

If a container restarts too frequently, an alert is sent.

⸻

🧪 Safe testing (recommended)

To test alerts without impacting Budibase, run:

docker run --rm \
  --name budi-log-test \
  --label com.docker.compose.project=budi \
  --label com.docker.compose.service=test-logger \
  busybox \
  sh -c 'while true; do echo "ERROR: synthetic test from watcher"; sleep 2; done'

Expected:
	•	The watcher detects the container
	•	An alert is triggered
	•	No Budibase service is affected

Stop the test with:

docker stop budi-log-test


⸻

💓 Heartbeat example

[heartbeat]
monitored=7
logs=1346
events=12
alerts=1
idle=1s

This confirms:
	•	the watcher is alive
	•	Docker is reachable
	•	logs and events are flowing

⸻

🧠 Design goals
	•	No modification of Budibase docker-compose
	•	No external dependencies (ELK, Loki, Prometheus…)
	•	Full control of alerting logic
	•	Easy to audit and extend

⸻

📜 License

MIT (or your preferred license)

⸻

🤝 Contributing

Issues and pull requests welcome.
The codebase is intentionally simple and self-contained.

⸻

🧩 Future ideas
	•	Rule configuration via JSON or .env
	•	Alert escalation policies
	•	Periodic summary notifications
	•	Metrics export (Prometheus)

⸻

👤 Author

Maintained by Emmanuel Sellier
