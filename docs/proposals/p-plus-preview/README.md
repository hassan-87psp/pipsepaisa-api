# P+ preview rollout (disabled by default)

1. Apply migration.sql in development only. Existing indicator access and admin approval remain authoritative; refusal/revocation stop preview as well.
2. Point the backend and frontend previews at the development database; enable only the approved P+ UUID in preview_products. Do not select an indicator by its editable title.
3. Exercise new and expired accounts, denied accounts, two sessions, scheduler-free expiry and chart cleanup. Follow Get Access to /eaindicator/ and verify existing MT5 ID, eligible broker USD 500 funding and private proof flow. Keep EX5 licensing and web approval distinct. Verify proof through the established reviewer, then use the existing approval mechanism for web access.
4. Before production activation verify backups and expected schema, then use the same allowlisted indicator ID. Turning off the row is the immediate rollback and retains consumed trials. Deploy frontend/backend code before switching on.
