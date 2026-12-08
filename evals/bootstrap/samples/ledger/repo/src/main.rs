use std::collections::BTreeMap;
use std::{env, fs, process};

/// One entry, `2026-01-04  groceries  -42.10`, as (month, amount in cents).
fn parse(line: &str) -> Option<(String, i64)> {
    let mut fields = line.split_whitespace();
    let day = fields.next()?;
    let _category = fields.next()?;
    let amount = fields.next()?;
    let negative = amount.starts_with('-');
    let unsigned = amount.trim_start_matches('-');
    let (whole, part) = unsigned.split_once('.').unwrap_or((unsigned, "0"));
    let cents = whole.parse::<i64>().ok()? * 100 + format!("{part:0<2}").parse::<i64>().ok()?;
    Some((day.get(..7)?.to_string(), if negative { -cents } else { cents }))
}

fn main() {
    let Some(book) = env::args().nth(2) else {
        eprintln!("usage: ledger total <book>");
        process::exit(2);
    };
    let text = fs::read_to_string(&book).unwrap_or_else(|e| {
        eprintln!("cannot read {book}: {e}");
        process::exit(1);
    });
    let mut sums: BTreeMap<String, i64> = BTreeMap::new();
    for (month, cents) in text.lines().filter(|l| !l.starts_with('#')).filter_map(parse) {
        *sums.entry(month).or_default() += cents;
    }
    for (month, cents) in sums {
        println!("{month}  {}.{:02}", cents / 100, (cents % 100).abs());
    }
}

#[cfg(test)]
mod tests {
    use super::parse;

    #[test]
    fn reads_cents() {
        assert_eq!(parse("2026-01-04  groceries  -42.10"), Some(("2026-01".into(), -4210)));
    }
}
