# DoraHacks submission draft

Status: DRAFT ONLY. Do not submit. Daud approves the final fields and submits, or names the exact submission step for approval.

Event: Stellar Hacks Full Orbit. Open theme, no tracks. Deadline 29 Dec 2026 20:00 UTC, 21:00 WAT. Internal target 28 Dec 2026. Judging: Working product 30, Innovation 25, Market fit 25, Code quality 20.

## Title

GhostProof Proof Arena

## Tagline

Drain the clone, seal the report, silence flips payout power, ghosting score published.

## Description (draft)

GhostProof is a Stellar testnet proof arena for security disclosure. All demo funds are testnet funds with no real value; there is no mainnet case and no real vulnerability report.

A researcher drains a clone Soroban vault inside the product, and the drain transaction plus vault state before and after are bound to a sealed report hash. The case reserves escrowed testnet funds at commit time and runs acknowledgement, triage, and decision countdowns. If the program decides on time, approval pays the first tranche. If a deadline is missed, anyone can escalate: the program signer seat flips to the researcher, researcher plus 2 of 3 auditors can approve, and the program cannot withdraw the reserve or swap auditors mid-case. After a fix, the same attack replays against the patched clone; its failure is attested on chain and pays the final tranche. Every program carries a public ghosting score, median response times and missed deadlines computed from contract events. AI security agents can file through an MCP tool surface with bond, duplicate check, and proof arena run attached.

What is new: in-product exploit proof bound to the case, patch replay attestation tranche, public ghosting score explorer, and agent MCP filing bound to proof. What is not claimed as new: escrow, hash commitment, deadlines, silence escalation, auditor quorum, encrypted report pointers, and anti-spam bonds. Patch3Q, Hats Finance, Immunefi, and BugChan already cover those designs, and the README discloses this.

Who it serves: Stellar protocol teams running bounties, and the researchers who file into them and currently eat ghosting, duplicate disputes with no receipt, and unprovable fix status.

Honest limits: testnet only; clone proof does not prove production exploitability; auditor quorum remains a trust assumption; report contents stay off chain behind an encrypted pointer; MCP filing is a spec plus CLI stub, not a hosted agent service.

## Tracks

None. Open theme, single ranking. Do not select a track that does not exist; if the form forces a choice, Daud decides at submission.

## Links checklist

- [ ] Public repo URL: TO FILL (full source, README complete, no TO FILL rows left)
- [x] Live demo link: https://ghostproof-sheik-s-projects1.vercel.app (Stellar testnet, labelled as testnet in first screen)
- [ ] Demo video, 2 minutes: TO FILL (script in docs/DEMO_SCRIPT.md)
- [ ] Contract IDs: arena vault TO FILL, case escrow TO FILL, program pool TO FILL
- [ ] Testnet transaction links: all 14 proof chain rows filled from README
- [ ] One-command run verified from a clean clone: TO CONFIRM
- [ ] Environment variables documented, no secrets in repo: TO CONFIRM
- [ ] Prior art disclosure present in README and description: done in draft
- [ ] Testnet-only statement present, demo funds labelled: done in draft
- [ ] Team and contact fields: TO FILL by Daud
- [ ] Winner paperwork readiness (ID check, W-8BEN) noted for Daud if placed: TO CONFIRM at registration

## Chance note (internal, do not paste into the form)

Testnet proof chain only. There is no mainnet lever in the plan and none should be claimed. The levers that remain are a complete linked testnet proof chain, a clean 2 minute video, one-command run, and one external validator reply if outreach lands. Any chance estimate must be based on those, not on real-fund traction.
