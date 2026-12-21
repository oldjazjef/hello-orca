// Rules of the settings forms. They are the same as in `@orca/protocol` (handles, capabilities, models, aliases,
// approved commands, Git addresses, branches, knowledge titles and reasons), so that the app rejects what the server would reject, before sending.

/// Why a value is invalid. The UI turns it into a localized text.
enum FieldProblem {
  required,
  tooLong,
  handle,
  capability,
  model,
  alias,
  command,
  gitUrl,
  branch,
  duplicateHandle,
  codexEditAndRun,
  number,
}

final RegExp _handle = RegExp(r'^[a-z0-9][a-z0-9-]{0,31}$');
final RegExp _capability = RegExp(r'^[a-z0-9][a-z0-9._-]{0,49}$');
final RegExp _model = RegExp(r'^[A-Za-z0-9][A-Za-z0-9._:/@\[\]-]*$');
final RegExp _alias = RegExp(r'^[a-z0-9][a-z0-9-]{0,62}$');
final RegExp _command = RegExp(r'^[A-Za-z0-9][A-Za-z0-9 ._/:=@+-]*$');
final RegExp _scpGitUrl = RegExp(
  r'^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:[A-Za-z0-9._~/-]+$',
);
final RegExp _branch = RegExp(r'^[A-Za-z0-9][A-Za-z0-9._/-]*$');
final RegExp _separators = RegExp(r'[\s,]+');

/// A name (team, agent, project): required, at most [max] characters.
FieldProblem? checkName(String value, {int max = 100}) {
  final trimmed = value.trim();
  if (trimmed.isEmpty) {
    return FieldProblem.required;
  }
  return trimmed.length > max ? FieldProblem.tooLong : null;
}

/// Optional text with a length limit (prompt fields, descriptions).
FieldProblem? checkText(String value, int max) =>
    value.trim().length > max ? FieldProblem.tooLong : null;

/// Handles are compared in lower case, like the server does (`Handle` lowercases).
String normalizeHandle(String value) => value.trim().toLowerCase();

FieldProblem? checkHandle(String value) {
  final handle = normalizeHandle(value);
  if (handle.isEmpty) {
    return FieldProblem.required;
  }
  return _handle.hasMatch(handle) ? null : FieldProblem.handle;
}

FieldProblem? checkCapability(String value) {
  final capability = value.trim();
  if (capability.isEmpty) {
    return FieldProblem.required;
  }
  return _capability.hasMatch(capability) ? null : FieldProblem.capability;
}

/// Model name; empty means "CLI default" and is valid.
FieldProblem? checkModel(String value) {
  final model = value.trim();
  if (model.isEmpty) {
    return null;
  }
  if (model.length > 100) {
    return FieldProblem.tooLong;
  }
  return _model.hasMatch(model) ? null : FieldProblem.model;
}

/// Aliases from a text field: comma, space or line break separate them; empty entries are dropped.
List<String> parseAliasList(String text) => text
    .split(_separators)
    .map((alias) => alias.trim())
    .where((alias) => alias.isNotEmpty)
    .toList();

FieldProblem? checkAlias(String value) {
  final alias = value.trim();
  if (alias.isEmpty) {
    return FieldProblem.required;
  }
  return _alias.hasMatch(alias) ? null : FieldProblem.alias;
}

/// The first invalid alias of a list, as a problem; `null` if all are valid.
FieldProblem? checkAliasList(String text) =>
    parseAliasList(text).any((alias) => !_alias.hasMatch(alias))
    ? FieldProblem.alias
    : null;

/// Commands from a text field: one per line; empty lines are dropped.
List<String> parseCommandLines(String text) => text
    .split('\n')
    .map((command) => command.trim())
    .where((command) => command.isNotEmpty)
    .toList();

FieldProblem? checkCommandLines(String text) {
  final commands = parseCommandLines(text);
  if (commands.length > 50) {
    return FieldProblem.tooLong;
  }
  return commands.any(
        (command) => command.length > 200 || !_command.hasMatch(command),
      )
      ? FieldProblem.command
      : null;
}

/// `https://host/path`, `ssh://[user@]host[:port]/path` or `git@host:path`, never with credentials (`isValidGitUrl`).
bool isValidGitUrl(String value) {
  if (value.contains(RegExp(r'\s')) || value.length > 500) {
    return false;
  }
  if (_scpGitUrl.hasMatch(value)) {
    return !value.startsWith('-');
  }
  final url = Uri.tryParse(value);
  if (url == null || !url.hasScheme || !url.hasAuthority) {
    return false;
  }
  final password = url.userInfo.contains(':');
  if (password ||
      url.host.isEmpty ||
      url.path.length <= 1 ||
      url.hasQuery ||
      url.hasFragment) {
    return false;
  }
  return switch (url.scheme) {
    'https' => url.userInfo.isEmpty,
    'ssh' => true,
    _ => false,
  };
}

FieldProblem? checkGitUrl(String value) {
  final url = value.trim();
  if (url.isEmpty) {
    return FieldProblem.required;
  }
  return isValidGitUrl(url) ? null : FieldProblem.gitUrl;
}

/// Branch name; empty means `main`.
FieldProblem? checkBranch(String value) {
  final branch = value.trim();
  if (branch.isEmpty) {
    return null;
  }
  final valid =
      branch.length <= 200 &&
      _branch.hasMatch(branch) &&
      !branch.contains('..') &&
      !branch.contains('//') &&
      !branch.endsWith('/') &&
      !branch.endsWith('.lock');
  return valid ? null : FieldProblem.branch;
}

/// Title of a knowledge entry (`Title` in `knowledge.ts`): required, at most 200 characters.
FieldProblem? checkKnowledgeTitle(String value) => checkName(value, max: 200);

/// Optional title when saving a chat message as knowledge: empty means "take it from the message".
FieldProblem? checkOptionalKnowledgeTitle(String value) =>
    value.trim().isEmpty ? null : checkKnowledgeTitle(value);

/// Reason of a rejection (`RejectKnowledgeRequest`): required, at most 1000 characters.
FieldProblem? checkKnowledgeReason(String value) => checkName(value, max: 1000);
