# Infrastructure (Bicep)

`main.bicep` creates, per environment: one Key Vault, two managed identities
(booking API and agent), and a "Key Vault Secrets User" role for each identity
on that vault only. It holds no secret values.

Preview first (changes nothing), then create:

```powershell
az deployment group what-if -g rg-sami-bistro -f infra/main.bicep -p infra/staging.bicepparam
az deployment group create  -g rg-sami-bistro -f infra/main.bicep -p infra/staging.bicepparam
```

Production uses `infra/prod.bicepparam` and needs approval.
