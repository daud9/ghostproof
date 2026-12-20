#![cfg(test)]
extern crate std;
use super::*;
use soroban_sdk::testutils::Address as _;
use soroban_sdk::{token, Env};

struct Fixture {
    env: Env,
    client: ArenaVaultClient<'static>,
    token: Address,
    victim: Address,
    attacker: Address,
}

fn setup() -> Fixture {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let token = env.register_stellar_asset_contract_v2(admin).address();
    let victim = Address::generate(&env);
    let attacker = Address::generate(&env);
    let sac = token::StellarAssetClient::new(&env, &token);
    sac.mint(&victim, &10_000);
    sac.mint(&attacker, &10_000);
    let id = env.register(ArenaVault, (token.clone(), victim.clone()));
    let client = ArenaVaultClient::new(&env, &id);
    Fixture { env, client, token, victim, attacker }
}

fn balance(f: &Fixture, who: &Address) -> i128 {
    token::Client::new(&f.env, &f.token).balance(who)
}

#[test]
fn deposit_and_legit_withdraw() {
    let f = setup();
    f.client.deposit(&f.victim, &1_000i128);
    assert_eq!(f.client.shares_of(&f.victim), 1_000);
    assert_eq!(f.client.vault_balance(), 1_000);
    f.client.withdraw(&f.victim, &f.victim, &400i128);
    assert_eq!(f.client.shares_of(&f.victim), 600);
    assert_eq!(f.client.vault_balance(), 600);
}

#[test]
fn withdraw_more_than_shares_fails() {
    let f = setup();
    f.client.deposit(&f.victim, &100i128);
    assert!(f.client.try_withdraw(&f.victim, &f.victim, &101i128).is_err());
    assert!(f.client.try_withdraw(&f.victim, &f.victim, &0i128).is_err());
    assert!(f.client.try_deposit(&f.victim, &0i128).is_err());
}

#[test]
fn same_drain_attack_fails_on_patched_vault() {
    let f = setup();
    f.client.deposit(&f.victim, &1_000i128);
    let attacker_before = balance(&f, &f.attacker);
    f.env.set_auths(&[]);
    assert!(f.client.try_withdraw(&f.victim, &f.attacker, &1_000i128).is_err());
    f.env.mock_all_auths();
    assert_eq!(f.client.vault_balance(), 1_000);
    assert_eq!(f.client.shares_of(&f.victim), 1_000);
    assert_eq!(balance(&f, &f.attacker), attacker_before);
    f.client.withdraw(&f.victim, &f.victim, &1_000i128);
    assert_eq!(f.client.vault_balance(), 0);
}
