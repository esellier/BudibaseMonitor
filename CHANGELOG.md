Changelog

All notable changes to this project will be documented in this file.

The format is based on Keep a Changelog￼
and this project loosely follows Semantic Versioning￼.

⸻

[0.1.0] - 2026-01-20

Added
	•	Initial public version of the Budibase Docker Log Watcher
	•	Automatic discovery of containers using com.docker.compose.project
	•	Real-time Docker log monitoring with proper stdout/stderr demultiplexing
	•	Log-based alert rules (ERROR, DB, HTTP 5XX)
	•	Restart loop detection using Docker events
	•	Docker daemon health monitoring
	•	Heartbeat mechanism to confirm watcher liveness
	•	Slack and email notification support
	•	Anti-spam mechanisms (thresholds, windows, cooldowns)
	•	PM2 integration (optional)
	•	Safe testing using an ephemeral Docker test container

Fixed
	•	Correct handling of Docker multiplexed log streams
	•	Reliable alert triggering based on real container logs

Security
	•	No direct Docker CLI calls
	•	Access limited to Docker socket permissions

⸻

[Unreleased]

Planned
	•	Rule configuration via external JSON or .env
	•	Alert escalation policies
	•	Periodic summary notifications
	•	Metrics export (Prometheus / OpenMetrics)
