# Validator outreach draft

Status: DRAFT ONLY. Do not send. Daud approves the target and the exact text first.

Purpose: one external validation signal before judging. A Stellar protocol team member or security researcher who confirms the ghosting and duplicate pain, or agrees to look at a testnet case, is worth more than broad posting. One person, one ask, no blast.

Scope note: testnet only. The ask never involves mainnet, real funds, or a real vulnerability. Do not offer payment for validation, and do not ask anyone to endorse the project publicly without seeing it work.

## Shortlist criteria

Pick ONE target who meets at least four of these:

1. Ships or audits Soroban contracts on Stellar, so the arena clone and escrow design are legible to them.
2. Has run, triaged, or filed into a bug bounty or disclosure process, so ghosting and duplicate disputes are lived experience, not theory.
3. Is reachable through a channel Daud already has (existing contact, community server, or public profile that accepts messages). No cold scraping of private contacts.
4. Can reply within the hackathon window. A validator who answers after judging adds nothing.
5. Has no conflict: not a judge for this event, not a competing entrant in the same lane.
6. Small enough team or profile that one message can plausibly get a human reply. A large foundation inbox does not count.

Shortlist format to fill before Daud approves (names TO FILL by Daud or from his existing contacts, none invented here):

| Candidate | Role | Why they fit (criteria numbers) | Channel | Risk |
|-----------|------|----------------------------------|---------|------|
| TO FILL | TO FILL | TO FILL | TO FILL | TO FILL |
| TO FILL | TO FILL | TO FILL | TO FILL | TO FILL |
| TO FILL | TO FILL | TO FILL | TO FILL | TO FILL |

Pick one primary. Contact a second only if the first declines or does not reply within 48 hours, and only with Daud approval.

## Message draft (for the one chosen validator)

> Subject: Quick testnet look: bounty escrow where silence flips payout power
>
> Hi [NAME],
>
> I am Daud, building GhostProof for Stellar Hacks Full Orbit. Short version: a researcher drains a clone vault inside the product, seals that proof to a bounty case, and if the program misses its decision deadline, anyone can escalate and the payout signer seat flips to the researcher, with 2 of 3 auditors still required. Program response times publish as a ghosting score from contract events.
>
> It is Stellar testnet only, demo funds, no real reports. Escrow and deadlines exist elsewhere (Patch3Q, Hats, Immunefi); the new parts are the in-product drain proof bound to the case, patch replay attestation paying the final tranche, the public ghosting score, and agent filing through MCP.
>
> Would you spend 10 minutes on the demo and tell me where the model breaks? One honest objection is more useful than praise. If it holds up, a short public comment that the pain is real would help, only if you mean it.
>
> Demo: [LINK TO FILL] Repo: [LINK TO FILL]
>
> Thanks,
> Daud

## Guardrails

- Daud approves target, channel, and final text before anything is sent.
- No mainnet ask, no real funds, no real vulnerability, no payment for endorsement.
- If they reply with criticism, log it verbatim in the repo notes and fix or disclose. Do not quote them publicly without permission.
- One follow-up maximum, after 48 hours, shorter than the first message.
