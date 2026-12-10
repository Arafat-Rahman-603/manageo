use serde::Serialize;

#[inline]
pub fn to_cents(amount: f64) -> i64 {
    (amount * 100.0).round() as i64
}

#[inline]
pub fn to_decimal(cents: i64) -> f64 {
    (cents as f64) / 100.0
}

pub fn calculate_new_balance(current_balance: f64, transaction_amount: f64, tx_type: &str) -> f64 {
    let current_cents = to_cents(current_balance);
    let amount_cents = to_cents(transaction_amount);
    match tx_type {
        "income" => to_decimal(current_cents + amount_cents),
        "expense" => to_decimal(current_cents - amount_cents),
        _ => current_balance,
    }
}

pub fn calculate_transfer(source_balance: f64, target_balance: f64, amount: f64) -> (f64, f64) {
    let source_cents = to_cents(source_balance);
    let target_cents = to_cents(target_balance);
    let amount_cents = to_cents(amount);
    (
        to_decimal(source_cents - amount_cents),
        to_decimal(target_cents + amount_cents),
    )
}

#[allow(dead_code)]
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BudgetProgress {
    pub spent: f64,
    pub remaining: f64,
    pub usage_percent: i64,
}

#[allow(dead_code)]
pub fn calculate_budget_progress(budget_amount: f64, spent_amount: f64) -> BudgetProgress {
    let budget_cents = to_cents(budget_amount);
    let spent_cents = to_cents(spent_amount);
    if budget_cents == 0 {
        return BudgetProgress {
            spent: spent_amount,
            remaining: 0.0,
            usage_percent: if spent_cents > 0 { 100 } else { 0 },
        };
    }
    let remaining_cents = (budget_cents - spent_cents).max(0);
    let usage_percent = (((spent_cents as f64) / (budget_cents as f64)) * 100.0)
        .round()
        .clamp(0.0, 100.0) as i64;
    BudgetProgress {
        spent: spent_amount,
        remaining: to_decimal(remaining_cents),
        usage_percent,
    }
}

pub fn calculate_net_worth(assets: &[f64], liabilities: &[f64]) -> f64 {
    let total_assets: i64 = assets.iter().map(|v| to_cents(*v)).sum();
    let total_liabilities: i64 = liabilities.iter().map(|v| to_cents(*v)).sum();
    to_decimal(total_assets - total_liabilities)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exact_cents_avoid_float_drift() {
        let b = calculate_new_balance(0.1, 0.2, "income");
        assert_eq!(b, 0.3);
        let (src, dst) = calculate_transfer(100.50, 10.25, 25.75);
        assert_eq!(src, 74.75);
        assert_eq!(dst, 36.0);
    }
}

