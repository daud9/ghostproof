#![cfg(test)]
extern crate std;
use super::*;
use soroban_sdk::testutils::{Address as _, Ledger as _};
use soroban_sdk::{token, vec, Env};

struct Fixture {
    env: Env,
    client: GhostProofClient<'static>,
    token: Address,
    owner: Address,
    researcher: Address,
    payout: Address,
    auditors: Vec<Address>,
    program_id: u64,
}

fn setup() -> Fixture {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|l| l.timestamp = 1_000_000);
    let admin = Address::generate(&env);
    let token = env
        .register_stellar_asset_contract_v2(admin.clone())
        .address();
    let sac = token::StellarAssetClient::new(&env, &token);
    let owner = Address::generate(&env);
    let researcher = Address::generate(&env);
    let payout = Address::generate(&env);
    let auditors = vec![
        &env,
        Address::generate(&env),
        Address::generate(&env),
        Address::generate(&env),
    ];
    for who in [&owner, &researcher, &payout] {
        sac.mint(who, &1_000_000);
    }
    let contract_id = env.register(GhostProof, (token.clone(),));
    let client = GhostProofClient::new(&env, &contract_id);
    let program_id = client.create_program(
        &owner,
        &vec![&env, 100i128, 500, 1_000, 5_000],
        &50i128,
        &100u64,
        &100u64,
        &100u64,
        &100u64,
        &auditors,
    );
    client.fund_program(&owner, &program_id, &10_000i128);
    Fixture {
        env,
        client,
        token,
        owner,
        researcher,
        payout,
        auditors,
        program_id,
    }
}

fn hash(env: &Env, byte: u8) -> BytesN<32> {
    BytesN::from_array(env, &[byte; 32])
}

fn commit(f: &Fixture, report: u8, proof: u8, severity: u32) -> u64 {
    let commit = f.client.payout_commitment(&f.payout);
    f.client.commit_case(
        &f.researcher,
        &f.program_id,
        &hash(&f.env, report),
        &hash(&f.env, proof),
        &severity,
        &f.payout,
        &commit,
    )
}

fn balance(f: &Fixture, who: &Address) -> i128 {
    token::Client::new(&f.env, &f.token).balance(who)
}

fn contract_balance(f: &Fixture) -> i128 {
    balance(f, &f.client.address)
}

fn advance(f: &Fixture, secs: u64) {
    let now = f.env.ledger().timestamp();
    f.env.ledger().with_mut(|l| l.timestamp = now + secs);
}

fn approve_fully(f: &Fixture, case_id: u64) {
    f.client.seat_approve(&f.owner, &case_id);
    f.client
        .auditor_approve(&f.auditors.get(0).unwrap(), &case_id);
    f.client
        .auditor_approve(&f.auditors.get(1).unwrap(), &case_id);
}

#[test]
fn happy_path_ack_triage_decide_tranches_and_attestation() {
    let f = setup();
    let case_id = commit(&f, 1, 2, 2); // high tier, 1000 reserved, 50 bond
    let program = f.client.get_program(&f.program_id);
    assert_eq!(program.pool, 9_000);
    assert_eq!(program.reserved, 1_000);

    f.client.acknowledge(&f.owner, &case_id);
    f.client.triage(&f.owner, &case_id);
    f.client.decide(&f.owner, &case_id, &true);
    // Seat alone is not approval: quorum still required.
    assert_eq!(f.client.get_case(&case_id).status, status::TRIAGED);
    assert!(f
        .client
        .try_pay_tranche1(&f.researcher, &case_id)
        .is_err());
    f.client
        .auditor_approve(&f.auditors.get(0).unwrap(), &case_id);
    assert_eq!(f.client.get_case(&case_id).status, status::TRIAGED);
    f.client
        .auditor_approve(&f.auditors.get(2).unwrap(), &case_id);
    assert_eq!(f.client.get_case(&case_id).status, status::APPROVED);

    let payout_before = balance(&f, &f.payout);
    let researcher_before = balance(&f, &f.researcher);
    let t1 = f.client.pay_tranche1(&f.researcher, &case_id);
    assert_eq!(t1, 500);
    assert_eq!(balance(&f, &f.payout), payout_before + 500);
    // Bond refunded with tranche 1.
    assert_eq!(balance(&f, &f.researcher), researcher_before + 50);
    // Double pay is impossible.
    assert!(f
        .client
        .try_pay_tranche1(&f.researcher, &case_id)
        .is_err());
    // Tranche 2 locked before attestation or timer.
    assert!(f
        .client
        .try_pay_tranche2(&f.researcher, &case_id)
        .is_err());

    let patched_vault = Address::generate(&f.env);
    let digest = f
        .client
        .attestation_digest_for(&hash(&f.env, 2), &patched_vault, &case_id);
    f.client.submit_patch_attestation(
        &f.auditors.get(0).unwrap(),
        &case_id,
        &patched_vault,
        &digest,
    );
    // Attestation replay is rejected.
    assert!(f
        .client
        .try_submit_patch_attestation(
            &f.auditors.get(1).unwrap(),
            &case_id,
            &patched_vault,
            &digest,
        )
        .is_err());
    let t2 = f.client.pay_tranche2(&f.researcher, &case_id);
    assert_eq!(t2, 500);
    assert_eq!(f.client.get_case(&case_id).status, status::PAID);
    assert!(f
        .client
        .try_pay_tranche2(&f.researcher, &case_id)
        .is_err());
    let program = f.client.get_program(&f.program_id);
    assert_eq!(program.reserved, 0);
    assert_eq!(program.paid_total, 1);
    assert_eq!(contract_balance(&f), program.pool);
}

#[test]
fn reserved_funds_cannot_be_withdrawn() {
    let f = setup();
    let _case_id = commit(&f, 1, 2, 3); // critical 5000 reserved
    assert!(f
        .client
        .try_withdraw_program(&f.owner, &f.program_id, &5_001i128)
        .is_err());
    f.client
        .withdraw_program(&f.owner, &f.program_id, &5_000i128);
    assert_eq!(f.client.get_program(&f.program_id).pool, 0);
    assert_eq!(f.client.get_program(&f.program_id).reserved, 5_000);
    // A stranger cannot withdraw at all.
    let stranger = Address::generate(&f.env);
    assert!(f
        .client
        .try_withdraw_program(&stranger, &f.program_id, &1i128)
        .is_err());
}

#[test]
fn duplicate_loses_priority_with_receipt_and_bond_refund() {
    let f = setup();
    let first = commit(&f, 7, 8, 1);
    // Second researcher, same report hash, different proof.
    let other = Address::generate(&f.env);
    token::StellarAssetClient::new(&f.env, &f.token).mint(&other, &1_000);
    let commit_hash = f.client.payout_commitment(&other);
    let dup = f.client.commit_case(
        &other,
        &f.program_id,
        &hash(&f.env, 7),
        &hash(&f.env, 9),
        &1u32,
        &other,
        &commit_hash,
    );
    let dup_case = f.client.get_case(&dup);
    assert_eq!(dup_case.status, status::DUPLICATE);
    assert_eq!(dup_case.duplicate_of, first);
    assert_eq!(dup_case.amount, 0);
    // No second reserve was taken.
    assert_eq!(f.client.get_program(&f.program_id).reserved, 500);
    let before = balance(&f, &other);
    f.client.claim_bond_refund(&other, &dup);
    assert_eq!(balance(&f, &other), before + 50);
    assert_eq!(f.client.get_case(&dup).status, status::CLOSED);
    // Bond refund cannot be claimed twice.
    assert!(f.client.try_claim_bond_refund(&other, &dup).is_err());
}

#[test]
fn replay_protection_same_researcher_and_proof_reuse() {
    let f = setup();
    let _first = commit(&f, 1, 2, 0);
    let commit_hash = f.client.payout_commitment(&f.payout);
    // Same researcher, same report: replay.
    assert!(f
        .client
        .try_commit_case(
            &f.researcher,
            &f.program_id,
            &hash(&f.env, 1),
            &hash(&f.env, 3),
            &0u32,
            &f.payout,
            &commit_hash,
        )
        .is_err());
    // New report but reused arena proof: replay.
    assert!(f
        .client
        .try_commit_case(
            &f.researcher,
            &f.program_id,
            &hash(&f.env, 4),
            &hash(&f.env, 2),
            &0u32,
            &f.payout,
            &commit_hash,
        )
        .is_err());
}

#[test]
fn payout_commitment_mismatch_rejected() {
    let f = setup();
    let wrong = hash(&f.env, 99);
    assert!(f
        .client
        .try_commit_case(
            &f.researcher,
            &f.program_id,
            &hash(&f.env, 1),
            &hash(&f.env, 2),
            &0u32,
            &f.payout,
            &wrong,
        )
        .is_err());
}

#[test]
fn escalation_flips_seat_to_researcher_after_missed_ack() {
    let f = setup();
    let case_id = commit(&f, 1, 2, 2);
    // Too early.
    let anyone = Address::generate(&f.env);
    assert!(f.client.try_escalate(&anyone, &case_id).is_err());
    advance(&f, 101); // ack window missed
    f.client.escalate(&anyone, &case_id);
    let case = f.client.get_case(&case_id);
    assert_eq!(case.status, status::ESCALATED);
    assert_eq!(case.seat, f.researcher);
    assert!(case.escalated);
    // Program can no longer ack or seat-approve.
    assert!(f.client.try_acknowledge(&f.owner, &case_id).is_err());
    assert!(f.client.try_seat_approve(&f.owner, &case_id).is_err());
    // Escalation cannot repeat.
    assert!(f.client.try_escalate(&anyone, &case_id).is_err());
    // Researcher seat plus 2 auditors still gates payment.
    f.client.seat_approve(&f.researcher, &case_id);
    assert!(f
        .client
        .try_pay_tranche1(&anyone, &case_id)
        .is_err());
    f.client
        .auditor_approve(&f.auditors.get(0).unwrap(), &case_id);
    f.client
        .auditor_approve(&f.auditors.get(1).unwrap(), &case_id);
    assert_eq!(f.client.get_case(&case_id).status, status::APPROVED);
    let t1 = f.client.pay_tranche1(&anyone, &case_id);
    assert_eq!(t1, 500);
    assert_eq!(f.client.get_program(&f.program_id).escalated_total, 1);
}

#[test]
fn escalation_after_missed_decide_deadline() {
    let f = setup();
    let case_id = commit(&f, 1, 2, 0);
    f.client.acknowledge(&f.owner, &case_id);
    f.client.triage(&f.owner, &case_id);
    advance(&f, 301); // past decide_by (commit + 300)
    let anyone = Address::generate(&f.env);
    f.client.escalate(&anyone, &case_id);
    assert_eq!(f.client.get_case(&case_id).seat, f.researcher);
    // Late decide by the ghosting program is blocked.
    assert!(f.client.try_decide(&f.owner, &case_id, &true).is_err());
}

#[test]
fn invalid_quorum_and_double_votes_rejected() {
    let f = setup();
    let case_id = commit(&f, 1, 2, 0);
    let stranger = Address::generate(&f.env);
    // Stranger is not an auditor.
    assert!(f.client.try_auditor_approve(&stranger, &case_id).is_err());
    // Program owner is not an auditor either.
    assert!(f.client.try_auditor_approve(&f.owner, &case_id).is_err());
    // Researcher cannot seat-approve before escalation.
    assert!(f
        .client
        .try_seat_approve(&f.researcher, &case_id)
        .is_err());
    let a0 = f.auditors.get(0).unwrap();
    f.client.auditor_approve(&a0, &case_id);
    // Same auditor twice does not make a quorum.
    assert!(f.client.try_auditor_approve(&a0, &case_id).is_err());
    f.client.seat_approve(&f.owner, &case_id);
    assert!(f.client.try_seat_approve(&f.owner, &case_id).is_err());
    // Seat plus one auditor is still not approval.
    assert_ne!(f.client.get_case(&case_id).status, status::APPROVED);
    assert!(f
        .client
        .try_pay_tranche1(&f.researcher, &case_id)
        .is_err());
}

#[test]
fn auditor_set_frozen_per_case() {
    let f = setup();
    let case_id = commit(&f, 1, 2, 0);
    let new_auditors = vec![
        &f.env,
        Address::generate(&f.env),
        Address::generate(&f.env),
        Address::generate(&f.env),
    ];
    f.client
        .update_auditors(&f.owner, &f.program_id, &new_auditors);
    // New auditor has no power over the open case.
    assert!(f
        .client
        .try_auditor_approve(&new_auditors.get(0).unwrap(), &case_id)
        .is_err());
    // Frozen auditors still approve it.
    f.client
        .auditor_approve(&f.auditors.get(0).unwrap(), &case_id);
    f.client
        .auditor_approve(&f.auditors.get(1).unwrap(), &case_id);
    f.client.seat_approve(&f.owner, &case_id);
    assert_eq!(f.client.get_case(&case_id).status, status::APPROVED);
}

fn rejected_case(f: &Fixture, report: u8, proof: u8) -> u64 {
    let case_id = commit(f, report, proof, 1);
    f.client.acknowledge(&f.owner, &case_id);
    f.client.triage(&f.owner, &case_id);
    f.client.decide(&f.owner, &case_id, &false);
    case_id
}

#[test]
fn reject_clean_votes_refund_bond_and_release_reserve() {
    let f = setup();
    let case_id = rejected_case(&f, 1, 2);
    let program = f.client.get_program(&f.program_id);
    assert_eq!(program.reserved, 0);
    assert_eq!(program.pool, 10_000);
    let before = balance(&f, &f.researcher);
    f.client
        .auditor_spam_vote(&f.auditors.get(0).unwrap(), &case_id, &false);
    // One clean vote does not resolve yet.
    assert_eq!(balance(&f, &f.researcher), before);
    f.client
        .auditor_spam_vote(&f.auditors.get(1).unwrap(), &case_id, &false);
    assert_eq!(balance(&f, &f.researcher), before + 50);
    assert_eq!(f.client.get_case(&case_id).bond_state, bond_state::REFUNDED);
    assert_eq!(f.client.get_case(&case_id).status, status::CLOSED);
}

#[test]
fn reject_spam_quorum_slashes_bond_to_pool() {
    let f = setup();
    let case_id = rejected_case(&f, 1, 2);
    let pool_before = f.client.get_program(&f.program_id).pool;
    let researcher_before = balance(&f, &f.researcher);
    f.client
        .auditor_spam_vote(&f.auditors.get(0).unwrap(), &case_id, &true);
    // One spam vote cannot slash.
    assert_eq!(f.client.get_program(&f.program_id).pool, pool_before);
    // Same auditor cannot vote twice to fake a quorum.
    assert!(f
        .client
        .try_auditor_spam_vote(&f.auditors.get(0).unwrap(), &case_id, &true)
        .is_err());
    f.client
        .auditor_spam_vote(&f.auditors.get(1).unwrap(), &case_id, &true);
    assert_eq!(f.client.get_program(&f.program_id).pool, pool_before + 50);
    assert_eq!(balance(&f, &f.researcher), researcher_before);
    assert_eq!(f.client.get_case(&case_id).bond_state, bond_state::SLASHED);
    // Slashed bond cannot be refunded afterwards.
    assert!(f
        .client
        .try_claim_bond_refund(&f.researcher, &case_id)
        .is_err());
}

#[test]
fn reject_without_spam_quorum_refunds_after_timer() {
    let f = setup();
    let case_id = rejected_case(&f, 1, 2);
    // Early claim blocked.
    assert!(f
        .client
        .try_claim_bond_refund(&f.researcher, &case_id)
        .is_err());
    advance(&f, 401); // past disclose_by
    let before = balance(&f, &f.researcher);
    f.client.claim_bond_refund(&f.researcher, &case_id);
    assert_eq!(balance(&f, &f.researcher), before + 50);
}

#[test]
fn tranche2_unlocks_on_disclosure_timer_without_attestation() {
    let f = setup();
    let case_id = commit(&f, 1, 2, 0);
    approve_fully(&f, case_id);
    f.client.pay_tranche1(&f.researcher, &case_id);
    assert!(f
        .client
        .try_pay_tranche2(&f.researcher, &case_id)
        .is_err());
    advance(&f, 101); // disclose window after approval
    let t2 = f.client.pay_tranche2(&f.researcher, &case_id);
    assert_eq!(t2, 50);
    assert_eq!(f.client.get_case(&case_id).status, status::PAID);
}

#[test]
fn attestation_mismatch_and_wrong_caller_rejected() {
    let f = setup();
    let case_id = commit(&f, 1, 2, 0);
    approve_fully(&f, case_id);
    f.client.pay_tranche1(&f.researcher, &case_id);
    let patched_vault = Address::generate(&f.env);
    // Hash bound to a different case fails.
    let wrong_case_digest =
        f.client
            .attestation_digest_for(&hash(&f.env, 2), &patched_vault, &(case_id + 9));
    assert!(f
        .client
        .try_submit_patch_attestation(
            &f.auditors.get(0).unwrap(),
            &case_id,
            &patched_vault,
            &wrong_case_digest,
        )
        .is_err());
    // Researcher cannot attest their own patch.
    let digest = f
        .client
        .attestation_digest_for(&hash(&f.env, 2), &patched_vault, &case_id);
    assert!(f
        .client
        .try_submit_patch_attestation(&f.researcher, &case_id, &patched_vault, &digest)
        .is_err());
    // Correct attestation still works after failed attempts.
    f.client.submit_patch_attestation(
        &f.owner,
        &case_id,
        &patched_vault,
        &digest,
    );
    assert_eq!(f.client.pay_tranche2(&f.researcher, &case_id), 50);
}

#[test]
fn disclose_unpaid_case_after_timer_releases_everything() {
    let f = setup();
    let case_id = commit(&f, 1, 2, 2);
    let anyone = Address::generate(&f.env);
    assert!(f.client.try_disclose(&anyone, &case_id).is_err());
    advance(&f, 401);
    let before = balance(&f, &f.researcher);
    f.client.disclose(&anyone, &case_id);
    let case = f.client.get_case(&case_id);
    assert_eq!(case.status, status::DISCLOSED);
    assert!(case.disclosed_at > 0);
    assert_eq!(balance(&f, &f.researcher), before + 50);
    let program = f.client.get_program(&f.program_id);
    assert_eq!(program.reserved, 0);
    assert_eq!(program.pool, 10_000);
    // Disclosure cannot repeat, and a disclosed case cannot be paid.
    assert!(f.client.try_disclose(&anyone, &case_id).is_err());
    assert!(f
        .client
        .try_pay_tranche1(&anyone, &case_id)
        .is_err());
}

#[test]
fn auth_matrix_roles_and_missing_auth() {
    let f = setup();
    let case_id = commit(&f, 1, 2, 0);
    // Researcher and auditors cannot perform program steps.
    assert!(f.client.try_acknowledge(&f.researcher, &case_id).is_err());
    assert!(f
        .client
        .try_acknowledge(&f.auditors.get(0).unwrap(), &case_id)
        .is_err());
    // Triage before ack is a wrong-status transition.
    assert!(f.client.try_triage(&f.owner, &case_id).is_err());
    // Decide before triage is blocked.
    f.client.acknowledge(&f.owner, &case_id);
    assert!(f.client.try_decide(&f.owner, &case_id, &true).is_err());
    // Missing authorization entirely: the host rejects the call.
    f.env.set_auths(&[]);
    assert!(f.client.try_triage(&f.owner, &case_id).is_err());
    f.env.mock_all_auths();
    f.client.triage(&f.owner, &case_id);
}

#[test]
fn paused_program_and_invalid_config_and_insufficient_pool() {
    let f = setup();
    f.client.set_paused(&f.owner, &f.program_id, &true);
    let commit_hash = f.client.payout_commitment(&f.payout);
    assert!(f
        .client
        .try_commit_case(
            &f.researcher,
            &f.program_id,
            &hash(&f.env, 1),
            &hash(&f.env, 2),
            &0u32,
            &f.payout,
            &commit_hash,
        )
        .is_err());
    f.client.set_paused(&f.owner, &f.program_id, &false);
    // Severity out of range.
    assert!(f
        .client
        .try_commit_case(
            &f.researcher,
            &f.program_id,
            &hash(&f.env, 1),
            &hash(&f.env, 2),
            &4u32,
            &f.payout,
            &commit_hash,
        )
        .is_err());
    // Drain the pool, then a critical case cannot reserve.
    f.client
        .withdraw_program(&f.owner, &f.program_id, &9_000i128);
    assert!(f
        .client
        .try_commit_case(
            &f.researcher,
            &f.program_id,
            &hash(&f.env, 1),
            &hash(&f.env, 2),
            &3u32,
            &f.payout,
            &commit_hash,
        )
        .is_err());
    // Duplicate auditors and non-increasing tiers are invalid config.
    let dup_auditors = vec![
        &f.env,
        f.auditors.get(0).unwrap(),
        f.auditors.get(0).unwrap(),
        f.auditors.get(1).unwrap(),
    ];
    assert!(f
        .client
        .try_create_program(
            &f.owner,
            &vec![&f.env, 100i128, 500, 1_000, 5_000],
            &50i128,
            &100u64,
            &100u64,
            &100u64,
            &100u64,
            &dup_auditors,
        )
        .is_err());
    assert!(f
        .client
        .try_create_program(
            &f.owner,
            &vec![&f.env, 500i128, 500, 1_000, 5_000],
            &50i128,
            &100u64,
            &100u64,
            &100u64,
            &100u64,
            &f.auditors,
        )
        .is_err());
}

#[test]
fn ghosting_counters_track_ack_and_escalation() {
    let f = setup();
    let c1 = commit(&f, 1, 2, 0);
    advance(&f, 40);
    f.client.acknowledge(&f.owner, &c1);
    let c2 = commit(&f, 3, 4, 0);
    advance(&f, 101);
    let anyone = Address::generate(&f.env);
    f.client.escalate(&anyone, &c2);
    let program = f.client.get_program(&f.program_id);
    assert_eq!(program.cases_total, 2);
    assert_eq!(program.acked_total, 1);
    assert_eq!(program.total_ack_secs, 40);
    assert_eq!(program.escalated_total, 1);
}

/// Property style randomized sequence: drive random valid and invalid
/// transitions and assert the money invariants after every step.
/// Invariants: contract balance equals pool plus reserved plus held
/// bonds; no case pays more than its amount; reserved never negative.
#[test]
fn randomized_sequence_preserves_money_invariants() {
    let f = setup();
    let mut seed: u64 = 0x9e3779b97f4a7c15;
    let mut next = move || {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        seed
    };
    let mut cases: std::vec::Vec<u64> = std::vec::Vec::new();
    let anyone = Address::generate(&f.env);
    for step in 0..240u32 {
        let op = next() % 10;
        match op {
            0 => {
                let report = (step % 250) as u8;
                let commit_hash = f.client.payout_commitment(&f.payout);
                if let Ok(Ok(id)) = f.client.try_commit_case(
                    &f.researcher,
                    &f.program_id,
                    &hash(&f.env, report.wrapping_add(1)),
                    &hash(&f.env, report.wrapping_add(101)),
                    &((next() % 4) as u32),
                    &f.payout,
                    &commit_hash,
                ) {
                    cases.push(id);
                }
            }
            1 if !cases.is_empty() => {
                let id = cases[(next() as usize) % cases.len()];
                let _ = f.client.try_acknowledge(&f.owner, &id);
            }
            2 if !cases.is_empty() => {
                let id = cases[(next() as usize) % cases.len()];
                let _ = f.client.try_triage(&f.owner, &id);
            }
            3 if !cases.is_empty() => {
                let id = cases[(next() as usize) % cases.len()];
                let _ = f.client.try_decide(&f.owner, &id, &(next() % 2 == 0));
            }
            4 if !cases.is_empty() => {
                let id = cases[(next() as usize) % cases.len()];
                let _ = f.client.try_escalate(&anyone, &id);
            }
            5 if !cases.is_empty() => {
                let id = cases[(next() as usize) % cases.len()];
                let seat = f.client.get_case(&id).seat;
                let _ = f.client.try_seat_approve(&seat, &id);
            }
            6 if !cases.is_empty() => {
                let id = cases[(next() as usize) % cases.len()];
                let auditor = f.auditors.get((next() % 3) as u32).unwrap();
                let _ = f.client.try_auditor_approve(&auditor, &id);
            }
            7 if !cases.is_empty() => {
                let id = cases[(next() as usize) % cases.len()];
                let _ = f.client.try_pay_tranche1(&anyone, &id);
                let _ = f.client.try_pay_tranche2(&anyone, &id);
            }
            8 if !cases.is_empty() => {
                let id = cases[(next() as usize) % cases.len()];
                let auditor = f.auditors.get((next() % 3) as u32).unwrap();
                let _ = f.client.try_auditor_spam_vote(&auditor, &id, &(next() % 2 == 0));
                let _ = f.client.try_claim_bond_refund(&anyone, &id);
                let _ = f.client.try_disclose(&anyone, &id);
            }
            _ => advance(&f, 37),
        }
        // Invariant check after every step.
        let program = f.client.get_program(&f.program_id);
        assert!(program.pool >= 0 && program.reserved >= 0);
        let mut held_bonds = 0i128;
        for id in &cases {
            let case = f.client.get_case(id);
            assert!(case.paid_total <= case.amount, "case {} overpaid", id);
            if case.tranche2_paid {
                assert!(case.tranche1_paid);
                assert_eq!(case.paid_total, case.amount);
            }
            if case.bond_state == bond_state::HELD {
                held_bonds += case.bond;
            }
        }
        assert_eq!(
            contract_balance(&f),
            program.pool + program.reserved + held_bonds,
            "balance invariant broke at step {}",
            step
        );
    }
    assert!(!cases.is_empty());
}
