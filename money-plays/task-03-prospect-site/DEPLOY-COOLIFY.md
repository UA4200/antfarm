# Deploy TASK-03 on Coolify (Mac mini, 16GB)

Run on the Mac mini. Nothing below exposes the site to the internet.

## 1. Preflight (read-only)
```bash
docker info >/dev/null 2>&1 && echo "docker OK" || echo "BLOCKED: Docker not running"
docker ps --format '{{.Names}}\t{{.Image}}\t{{.Ports}}' | grep -i coolify || echo "BLOCKED: no Coolify containers"
curl -s -o /dev/null -w "coolify UI %{http_code}\n" http://localhost:8000
lsof -nP -iTCP:8093 -sTCP:LISTEN || echo "port 8093 free"
```
If Coolify is missing, stop and report Blocked. Installing Coolify is a separate decision for Nathan (its official installer targets Linux servers; on macOS it needs a Linux VM such as OrbStack or Colima).

## 2. Smoke test the image without Coolify
```bash
cd ~/workspace/money-plays/logs/task-03-build/site
docker build -t task03-site:local .
docker run -d --name task03-smoke -p 127.0.0.1:8093:80 task03-site:local
sleep 2; curl -fsS http://127.0.0.1:8093/health && curl -fsS http://127.0.0.1:8093/ | grep -c 'application/ld+json'
docker rm -f task03-smoke        # clean up the smoke test
```
Expected: `ok`, then `2`.

## 3. Add to Coolify (UI, no secrets needed)
1. Coolify UI at http://localhost:8000, then Projects, New, "open-empire-prospects".
2. Add Resource. If the site is pushed to a GitHub branch, pick the repo and branch with Build Pack "Dockerfile" and base directory `/site`. Otherwise use "Docker Compose (empty)" and paste `site/docker-compose.yml`.
3. Ports exposed: `80`. Do NOT set a public domain. Leave it on the local/sslip address Coolify gives, or map 127.0.0.1:8093.
4. Health check path: `/health`.
5. Deploy, then check: `curl -fsS http://127.0.0.1:8093/health`.

## Rollback
In Coolify: open the resource, then Stop, or Delete resource. Without Coolify: `docker compose -f site/docker-compose.yml down`. Nothing else on the mini is changed by this deploy.
