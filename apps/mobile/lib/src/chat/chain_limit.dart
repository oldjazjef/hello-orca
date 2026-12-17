/// Loop protection: what limit a held job's queue reason names.
///
/// The server writes `Loop protection: … (25 jobs)`; the part in brackets is `<value> jobs|run time|costs|tokens`.
({String value, ChainLimitKind kind})? parseChainLimit(String? queueReason) {
  final inner =
      RegExp(r'\(([^()]+)\)\s*$').firstMatch(queueReason ?? '')?.group(1) ?? '';
  final match = RegExp(r'^(.+) (jobs|run time|costs|tokens)$')
      .firstMatch(inner);
  if (match == null) {
    return null;
  }
  final kind = switch (match.group(2)) {
    'jobs' => ChainLimitKind.jobs,
    'run time' => ChainLimitKind.runtime,
    'costs' => ChainLimitKind.cost,
    _ => ChainLimitKind.tokens,
  };
  return (value: match.group(1)!, kind: kind);
}

/// Which limit of the chain was reached.
enum ChainLimitKind { jobs, runtime, cost, tokens }
