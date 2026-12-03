# Infrastructure (Bicep)

`main.bicep` creates, per environment: one Key Vault, two managed identities
(booking API and agent), and a "Key Vault Secrets User" role for each identity
on that vault only. It holds no secret values.

Preview first (changes nothing), then create:

```powershell
az deployment group what-if --resource-group rg-sami-bistro --parameters infra/staging.bicepparam
az deployment group create --resource-group rg-sami-bistro --parameters infra/staging.bicepparam
```

Production uses `infra/prod.bicepparam` and needs approval.

## Manual steps for staging (Phase 2)
These were done by command, so they are not in `main.bicep`. Known drift: rebuilding staging from the file would not recreate them. Plan: import the apps into Bicep in Phase 8.

- Attached the identity to the app: `az containerapp identity assign --resource-group rg-sami-bistro --name ca-hello-api-staging --user-assigned id-booking-api-staging`
- Stored `database-url` in `kv-sami-staging-k4q`, and pointed the app's `database-url` secret at it with `az containerapp secret set ... keyvaultref:...,identityref:...`
- Turned on Entra login on `psql-sami-bistro-k4q` (password login left on) and made `marc@bashai.io` the Entra admin.
- Created the database login for the identity (once per environment, by the Entra admin): `node scripts/db-login.mjs id-booking-api-staging`, with `PGHOST` and `PGUSER` set. See the header of that script.
