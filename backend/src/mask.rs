//! Hides IP addresses from users who may read logs but not player addresses.

use regex::Regex;
use std::{
    borrow::Cow,
    net::{IpAddr, Ipv4Addr},
    sync::LazyLock,
};

pub const PLACEHOLDER: &str = "[IP hidden]";

/// A run of address characters holding at least two dots between digits, or two colons.
static CANDIDATE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"[0-9A-Fa-f:.]*(?:[0-9]\.[0-9]+\.[0-9]|:[0-9A-Fa-f.]*:)[0-9A-Fa-f:.]*")
        .expect("valid regex")
});
static IPV4: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?:^|[^0-9.])((?:[0-9]{1,3}\.){3}[0-9]{1,3})(?:[^0-9.]|\.?$)")
        .expect("valid regex")
});

/// Loopback and unspecified addresses say nothing about a player, and hiding them would only make
/// startup lines harder to read.
fn is_harmless(address: IpAddr) -> bool {
    let address = address.to_canonical();
    address.is_loopback() || address.is_unspecified()
}

/// The part of `run` to hide. `before` and `after` are the characters around it.
fn address_range(
    run: &str,
    before: Option<char>,
    after: Option<char>,
) -> Option<std::ops::Range<usize>> {
    let is_word = |c: Option<char>| c.is_some_and(|c| c.is_alphanumeric() || c == '_');

    // `v1.2.3.4` is a version number.
    if !matches!(before, Some('v' | 'V'))
        && let Some(found) = IPV4.captures(run).and_then(|captures| captures.get(1))
        && let Ok(address) = found.as_str().parse::<Ipv4Addr>()
    {
        // `::ffff:1.2.3.4` is one address, so hide all of it.
        let mapped = run[..found.end()].parse::<IpAddr>().ok();
        let start = if mapped.is_some() { 0 } else { found.start() };

        return (!is_harmless(mapped.unwrap_or(address.into()))).then_some(start..found.end());
    }

    // `Foo::bar` and `Class::add` must not be read as IPv6.
    if is_word(before) || is_word(after) {
        return None;
    }

    let trimmed = run.trim_end_matches('.');
    let trimmed = match trimmed.strip_suffix(':') {
        Some(rest) if !rest.ends_with(':') => rest,
        _ => trimmed,
    };
    let candidates = [
        Some(trimmed),
        // Java prints an address and its port as `2001:db8:0:0:0:0:0:1:25565`.
        trimmed.rsplit_once(':').map(|(address, _)| address),
    ];

    candidates.into_iter().flatten().find_map(|candidate| {
        let address = candidate.parse::<IpAddr>().ok()?;
        (address.is_ipv6() && !is_harmless(address)).then_some(0..candidate.len())
    })
}

pub fn mask_addresses(text: &str) -> Cow<'_, str> {
    let mut output = String::new();
    let mut copied = 0;

    for run in CANDIDATE.find_iter(text) {
        let before = text[..run.start()].chars().next_back();
        let after = text[run.end()..].chars().next();
        let Some(range) = address_range(run.as_str(), before, after) else {
            continue;
        };

        output.push_str(&text[copied..run.start() + range.start]);
        output.push_str(PLACEHOLDER);
        copied = run.start() + range.end;
    }

    if copied == 0 {
        return Cow::Borrowed(text);
    }
    output.push_str(&text[copied..]);
    Cow::Owned(output)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hides_player_addresses_and_keeps_ports() {
        assert_eq!(
            mask_addresses("Steve[/203.0.113.7:51324] logged in with entity id 12"),
            "Steve[/[IP hidden]:51324] logged in with entity id 12"
        );
        assert_eq!(
            mask_addresses("Alex (/198.51.100.20:4000) lost connection."),
            "Alex (/[IP hidden]:4000) lost connection."
        );
        assert_eq!(mask_addresses("banned 203.0.113.7."), "banned [IP hidden].");
        assert_eq!(
            mask_addresses("a 203.0.113.7, b 203.0.113.8"),
            "a [IP hidden], b [IP hidden]"
        );
    }

    #[test]
    fn hides_ipv6() {
        assert_eq!(
            mask_addresses("Steve[/[2001:db8::7]:51324] logged in"),
            "Steve[/[[IP hidden]]:51324] logged in"
        );
        assert_eq!(
            mask_addresses("Steve[/2001:db8:0:0:0:0:0:7:51324] logged in"),
            "Steve[/[IP hidden]:51324] logged in"
        );
        assert_eq!(
            mask_addresses("from ::ffff:203.0.113.7 ok"),
            "from [IP hidden] ok"
        );
    }

    #[test]
    fn keeps_text_that_only_looks_like_an_address() {
        for text in [
            "[12:34:56] [Server thread/INFO]: Done (3.123s)!",
            "Starting Minecraft server on 0.0.0.0:25565",
            "Connecting to 127.0.0.1:3306",
            "listening on [::1]:25565",
            "Loading plugin v1.2.3.4",
            "java.util.List::add and Foo::bar",
            "Paper version 1.21.4-123",
            "teleported to 12.5, 64.0, -100.25",
            "999.999.999.999",
        ] {
            assert_eq!(mask_addresses(text), text);
        }
    }
}
