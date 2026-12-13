# Deploying

Needs a Linux server with a public IP address and a domain name pointing at it.
Open ports 80, 443, 3478 (udp and tcp) and 49160-49200 (udp).

Create `deploy/.env` on the server:

```
SITE_ADDRESS=csira.example
PUBLIC_IP=<the server's public address>
TURN_SECRET=<long random string>
```

```
docker compose -f deploy/compose.prod.yaml up -d --build
```

Caddy gets the TLS certificate itself. The fossil log lives in the `fossils` volume; deleting that
volume is the only way to start another species, so back it up and leave it alone.

The relay is sized for a handful of visitors: `max-port`, `total-quota` and the published port range
limit how many tabs can be linked at once. Raise them together.

A server with its address behind NAT (some cloud providers) needs `--external-ip=public/private`
in place of `--listening-ip` and `--relay-ip`, as `compose.yaml` does.
