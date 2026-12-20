#![no_std]
//! Arena vault, patched version (Stellar testnet demo only).
//! Patched twin of the vulnerable arena vault: same interface, withdraw requires caller authorization, so the arena drain attack fails.

use soroban_sdk::{contract, contracterror, contractimpl, contracttype, symbol_short, token, Address, Env};

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    InvalidAmount = 1,
    InsufficientShares = 2,
}

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Token,
    Owner,
    Shares(Address),
}

#[contract]
pub struct ArenaVault;

#[contractimpl]
impl ArenaVault {
    pub fn __constructor(env: Env, token: Address, owner: Address) {
        env.storage().instance().set(&DataKey::Token, &token);
        env.storage().instance().set(&DataKey::Owner, &owner);
    }

    pub fn deposit(env: Env, from: Address, amount: i128) -> Result<i128, Error> {
        from.require_auth();
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        Self::token_client(&env).transfer(&from, &env.current_contract_address(), &amount);
        let shares = Self::shares_of(env.clone(), from.clone()) + amount;
        env.storage().persistent().set(&DataKey::Shares(from.clone()), &shares);
        env.events().publish((symbol_short!("deposit"),), (from, amount));
        Ok(shares)
    }

    /// Withdraw shares credited to `caller`, sending funds to `to`.
    /// PATCHED: identical interface, but `caller` must authorize the
    /// call. The arena attack, passing a victim as `caller` from an
    /// attacker account, fails authorization and moves no funds.
    pub fn withdraw(env: Env, caller: Address, to: Address, amount: i128) -> Result<(), Error> {
        caller.require_auth();
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        let shares = Self::shares_of(env.clone(), caller.clone());
        if shares < amount {
            return Err(Error::InsufficientShares);
        }
        env.storage()
            .persistent()
            .set(&DataKey::Shares(caller.clone()), &(shares - amount));
        Self::token_client(&env).transfer(&env.current_contract_address(), &to, &amount);
        env.events().publish((symbol_short!("withdraw"),), (caller, to, amount));
        Ok(())
    }

    pub fn shares_of(env: Env, who: Address) -> i128 {
        env.storage().persistent().get(&DataKey::Shares(who)).unwrap_or(0)
    }

    pub fn vault_balance(env: Env) -> i128 {
        Self::token_client(&env).balance(&env.current_contract_address())
    }

    pub fn owner(env: Env) -> Address {
        env.storage().instance().get(&DataKey::Owner).unwrap()
    }

    fn token_client(env: &Env) -> token::Client<'_> {
        let token: Address = env.storage().instance().get(&DataKey::Token).unwrap();
        token::Client::new(env, &token)
    }
}

#[cfg(test)]
mod test;
