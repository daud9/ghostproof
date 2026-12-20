# GhostProof demo script, 2 minutes, one take

Rules for the take: Stellar testnet only, say so on screen. Demo funds are testnet funds with no real value; the caption at 0:00 states it. Pre-seed every state before recording so no step waits on funding or deployment. Keep the explorer and the case room open in tabs. Record captions as burned-in text plus the caption track below, so the video works muted.

## Script

**0:00 to 0:25, Arena drain**
- Screen: Arena. Vault balance visible, labelled testnet.
- Action: click Drain. Balance empties, attack log fills, proof hash appears.
- Say: "This is a clone vault on Stellar testnet. I drain it inside GhostProof, and the drain transaction becomes case evidence."
- Caption: `Stellar testnet. Demo funds have no real value. Drain proof bound to the case.`

**0:25 to 0:50, Seal the case**
- Screen: File Case, then Case Room.
- Action: submit the sealed report hash with bond. Escrow shows reserved, three countdowns start. Flash the duplicate receipt for a second filer.
- Say: "The report hash, payout address, and proof are sealed. Funds are reserved, countdowns are running, and a duplicate filer gets a receipt showing exactly why they lost priority."
- Caption: `Sealed report. Reserved escrow. Acknowledgement, triage, decision countdowns.`

**0:50 to 1:15, Silence flips power**
- Screen: Case Room. Program acknowledges, then nothing.
- Action: fast forward the demo clock. Decision deadline expires, Escalate unlocks. Click Escalate.
- Say: "The program acknowledged, then went silent. The deadline expired, so anyone can escalate. The program signer seat flips to the researcher. They cannot withdraw the reserve or swap auditors."
- Caption: `Missed deadline. Escalation flips payout power on chain.`

**1:15 to 1:35, Tranche 1 pays**
- Screen: Case Room approvals, then payout confirmation.
- Action: researcher plus two auditor approvals land. Tranche 1 payout transaction link appears.
- Say: "Researcher plus two of three auditors approve. Tranche 1 pays to the address committed at filing."
- Caption: `2 of 3 auditors plus researcher. Tranche 1 paid on testnet.`

**1:35 to 1:50, Patch replay**
- Screen: Arena with patch toggle on.
- Action: run the same attack. It fails. Attestation lands, tranche 2 pays.
- Say: "Same attack, patched clone. It fails. That attestation pays the final tranche and closes the loop from exploit to fix."
- Caption: `Patch replay attestation. Tranche 2 paid.`

**1:50 to 2:00, Ghosting score close**
- Screen: Explorer, then Researcher Passport.
- Action: show the program ghosting score with the missed deadline, case timeline, and transaction links. End on the passport.
- Say: "And the silence is public. Every program carries a ghosting score from contract events. Drain the clone, seal the report, silence flips payout power."
- Caption: `Public ghosting score. GhostProof Proof Arena.`

## Caption track (plain text, in order)

1. Stellar testnet. Demo funds have no real value. Drain proof bound to the case.
2. Sealed report. Reserved escrow. Acknowledgement, triage, decision countdowns.
3. Missed deadline. Escalation flips payout power on chain.
4. 2 of 3 auditors plus researcher. Tranche 1 paid on testnet.
5. Patch replay attestation. Tranche 2 paid.
6. Public ghosting score. GhostProof Proof Arena.

## Fallback if a live transaction is slow

- Wait 5 seconds on screen, narrating the pending state. Do not cut silently; judges trust a visible pending state more than a jump.
- If it passes 10 seconds, switch to the pre-seeded identical case in the second tab and say: "That transaction is pending on testnet; here is the same step already confirmed in the seeded proof chain." Show the confirmed transaction link from the README proof table.
- Never fake a confirmation. Every fallback state must be a real earlier testnet transaction, labelled as seeded.
- If the wallet prompt blocks the take, stop, fix, and re-record. One clean take beats an edited rescue.

## Pre-record checklist

- [ ] Arena vault funded on testnet, drain rehearsed end to end.
- [ ] Case pre-seeded at acknowledgement stage with a short decision deadline for the fast forward.
- [ ] Auditor approval accounts ready, no password prompts mid-take.
- [ ] Duplicate receipt, explorer, and passport tabs open.
- [ ] README proof table filled, so every link shown resolves.
- [ ] Testnet label visible in the first frame.
