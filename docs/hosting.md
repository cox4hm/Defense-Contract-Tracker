# Hosting the tracker with a public link

The same recipe as the other dashboards: one small Linux server on Azure for Students, Docker Compose, and Caddy for
free HTTPS. Run everything below in the **Azure Cloud Shell** (the `>_` button at the top of portal.azure.com).

## 1. Create the server (about $5–6 a month from student credit)

```bash
az group create -n defense-tracker-rg -l northcentralus
az vm create -g defense-tracker-rg -n defense-tracker \
  --image Ubuntu2204 --size Standard_B2ats_v2 \
  --admin-username azureuser --generate-ssh-keys \
  --public-ip-address-dns-name defense-tracker-cox4hm
az vm open-port -g defense-tracker-rg -n defense-tracker --port 80,443 --priority 900
```

## 2. Install Docker and the app

```bash
az vm run-command invoke -g defense-tracker-rg -n defense-tracker --command-id RunShellScript --scripts '
curl -fsSL https://get.docker.com | sh
fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
echo "/swapfile none swap sw 0 0" >> /etc/fstab
cd /opt && git clone https://github.com/cox4hm/defense-contract-tracker.git && cd defense-contract-tracker
printf "ADMIN_TOKEN=%s\nDB_PASSWORD=%s\nSITE_ADDRESS=defense-tracker-cox4hm.northcentralus.cloudapp.azure.com\nSOURCE_URL=https://github.com/cox4hm/defense-contract-tracker\n" \
  "$(openssl rand -hex 24)" "$(openssl rand -hex 16)" > .env && chmod 600 .env
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build'
```

The first nationwide download takes one to two hours; the page fills in as it goes. Then open
`https://defense-tracker-cox4hm.northcentralus.cloudapp.azure.com`.

## Updating to a new version

```bash
az vm run-command invoke -g defense-tracker-rg -n defense-tracker --command-id RunShellScript --scripts '
cd /opt/defense-contract-tracker && git pull &&
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build'
```

The database updates itself when the scheduler restarts.

## Stopping the cost

`az group delete -n defense-tracker-rg` removes the server and everything on it.
