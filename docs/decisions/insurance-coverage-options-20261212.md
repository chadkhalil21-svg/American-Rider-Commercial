# Flexible qualifying insurance options — 12 December 2026

Status: proposed, not deployed.

## Decision
Remove wording implying a newly purchased standalone commercial policy is the only acceptable product. Existing insurance, an endorsement, or a vehicle-owner/fleet policy may qualify when actual coverage, applicable limits, insured Operator, vehicle, and American Rider activity are independently confirmed. No new policy is necessary when existing coverage qualifies. The current qualification engine already models listed drivers and TNC endorsements; do not modify it or weaken its gates merely to change guidance. Another platform's coverage alone is not accepted. Do not promise savings, self-certification, or platform master coverage.

## Delivery
The broker script is server-delivered. Change it and regression assertions only; no native mobile build, App Store submission, insurance monitoring, payments, dispatch, or market admission changes. Hardcoded app labels and physical Build 60 compatibility must be reviewed before declaring the experience fully updated. Run exact-head CI and verify deployed SHA and app behavior before production release. The platform's separate statutory lapse/deficiency insurance obligation remains unresolved by this patch.
