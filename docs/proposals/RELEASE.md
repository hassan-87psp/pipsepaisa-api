# Release plan: integrated Advanced Charts

Status: not approved, not applied. Each stage needs the owner's approval. A stage can stop without affecting the next visit to the site, and production works unchanged until stage 1.

| Stage | Action | Result | Undo |
|---|---|---|---|
| 1 | Merge the frontend pull request, wait for GitHub Pages and about 10 minutes for browser caches | Tool settings are remembered in the browser, price-axis labels, text tools; admin page without new entries | Revert the merge commit |
| 2 | Check the backend preview (`GET /api/private-chart` answers 405), merge the backend pull request, deploy that commit to production | New chart page. Premium indicators stay off, because there is no key | Promote the previous production deployment |
| 3 | Back up, then apply `protected-indicators/migration.sql` | Member drawings and settings, request system, admin page and unread counts | `protected-indicators/rollback.sql` |
| 4 | Create the server key, store its SHA-256 in the database and the key in Vercel, redeploy | Protected calculation possible | Remove the variable and redeploy |
| 5 | In the admin page: prepare P+ Matrix, compare it, enable it, give one test account access | First user test | Disable the indicator |
| 6 | Optional: deploy `notify-chart-alert` with its secret, then apply `background-alerts/migration.sql` | Price alerts with the chart closed, phone push for new requests | `background-alerts/rollback.sql`, remove the function |

Order matters: the frontend goes first, because the new chart page can send more tool settings than the old frontend stores (32 KB). Stages 3 and 6 are independent of each other and work in either order.

Before stage 3, compare the live policies, functions and tables named in the migration with the versions it expects. The migration runs in one transaction, so an error leaves the database unchanged.

After each stage: open the chart on a computer and a phone, switch timeframes, draw and reload, and check the Vercel runtime errors. After stage 3, also check that a second account sees none of the owner's drawings.

Costs: no new subscription is needed for the technical release. Vercel's Hobby plan allows non-commercial use only and includes 4 CPU hours a month, so paid access for customers needs a plan decision first.
