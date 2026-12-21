import 'package:orca_mobile/src/api/models/settings.dart';
import 'package:orca_mobile/src/settings/validators.dart';

/// Editable copy of an agent in the team editor; text fields hold the raw input.
class AgentDraft {
  AgentDraft({
    this.id,
    this.name = '',
    this.handle = '',
    this.rolePrompt = '',
    this.capability = 'claude',
    this.repositoryAliases = '',
    this.permissionMode = PermissionMode.edit,
    this.allowedCommands = '',
    this.model = '',
    this.effort,
    this.providerId,
  });

  factory AgentDraft.of(Agent agent) => AgentDraft(
    id: agent.id,
    name: agent.name,
    handle: agent.handle,
    rolePrompt: agent.rolePrompt,
    capability: agent.capability,
    repositoryAliases: agent.repositoryAliases.join(', '),
    permissionMode: agent.permissionMode,
    allowedCommands: agent.allowedCommands.join('\n'),
    model: agent.model ?? '',
    effort: agent.effort,
    providerId: agent.providerId,
  );

  /// A copy to edit; the original stays unchanged until the copy is saved.
  AgentDraft copy() => AgentDraft(
    id: id,
    name: name,
    handle: handle,
    rolePrompt: rolePrompt,
    capability: capability,
    repositoryAliases: repositoryAliases,
    permissionMode: permissionMode,
    allowedCommands: allowedCommands,
    model: model,
    effort: effort,
    providerId: providerId,
  );

  /// `null` for a new agent.
  final String? id;
  String name;
  String handle;
  String rolePrompt;
  String capability;

  /// Aliases separated by comma or space; empty = all repositories.
  String repositoryAliases;
  PermissionMode permissionMode;

  /// One approved command per line.
  String allowedCommands;
  String model;

  /// Reasoning effort; `null` = CLI default.
  String? effort;
  String? providerId;

  Map<String, Object?> toJson() => {
    'id': ?id,
    'name': name.trim(),
    'handle': normalizeHandle(handle),
    'rolePrompt': rolePrompt.trim(),
    'capability': capability.trim(),
    'repositoryAliases': parseAliasList(repositoryAliases),
    'permissions': {
      'mode': permissionMode.wire,
      'allowedCommands': permissionMode == PermissionMode.editAndRun
          ? parseCommandLines(allowedCommands)
          : const <String>[],
    },
    'model': model.trim().isEmpty ? null : model.trim(),
    'effort': effort,
    'providerId': providerId,
  };
}

/// Editable copy of a team (template or project team).
class TeamDraft {
  TeamDraft({
    this.name = '',
    this.handle = '',
    this.task = '',
    this.goal = '',
    this.description = '',
    this.workingMode = '',
    List<AgentDraft>? agents,
  }) : agents = agents ?? <AgentDraft>[];

  factory TeamDraft.of(Team team) => TeamDraft(
    name: team.name,
    handle: team.handle,
    task: team.task,
    goal: team.goal,
    description: team.description,
    workingMode: team.workingMode,
    agents: team.agents.map(AgentDraft.of).toList(),
  );

  String name;
  String handle;
  String task;
  String goal;
  String description;
  String workingMode;
  final List<AgentDraft> agents;

  Map<String, Object?> toJson() => {
    'name': name.trim(),
    'handle': normalizeHandle(handle),
    'task': task.trim(),
    'goal': goal.trim(),
    'description': description.trim(),
    'workingMode': workingMode.trim(),
    'agents': agents.map((agent) => agent.toJson()).toList(),
  };
}

/// Problems of a team draft, by field. Keys: `name`, `handle`, `task`, `goal`, `description`, `workingMode` for the
/// team, `agents.<index>.<field>` for an agent (fields like in [AgentDraft]).
typedef TeamProblems = Map<String, FieldProblem>;

/// Checks a team like `TeamInput` on the server: names, handles (unique, also against the team), capabilities,
/// models, aliases, commands, and that Codex agents cannot use the "approved commands" mode.
TeamProblems validateTeam(TeamDraft team) {
  final problems = <String, FieldProblem>{};
  void add(String key, FieldProblem? problem) {
    if (problem != null) {
      problems[key] = problem;
    }
  }

  add('name', checkName(team.name));
  add('handle', checkHandle(team.handle));
  add('task', checkText(team.task, 5000));
  add('goal', checkText(team.goal, 5000));
  add('description', checkText(team.description, 5000));
  add('workingMode', checkText(team.workingMode, 5000));
  final seen = <String>{normalizeHandle(team.handle)};
  for (final (index, agent) in team.agents.indexed) {
    for (final MapEntry(:key, :value) in validateAgent(agent, seen).entries) {
      problems['agents.$index.$key'] = value;
    }
    seen.add(normalizeHandle(agent.handle));
  }
  return problems;
}

/// Problems of one agent by field name; [takenHandles] are the handles of the team and the agents before it.
Map<String, FieldProblem> validateAgent(
  AgentDraft agent,
  Set<String> takenHandles,
) {
  final problems = <String, FieldProblem>{};
  void add(String key, FieldProblem? problem) {
    if (problem != null) {
      problems[key] = problem;
    }
  }

  add('name', checkName(agent.name));
  add(
    'handle',
    checkHandle(agent.handle) ??
        (takenHandles.contains(normalizeHandle(agent.handle))
            ? FieldProblem.duplicateHandle
            : null),
  );
  add('rolePrompt', checkText(agent.rolePrompt, 10000));
  add('capability', checkCapability(agent.capability));
  add('repositoryAliases', checkAliasList(agent.repositoryAliases));
  add('model', checkModel(agent.model));
  if (agent.permissionMode == PermissionMode.editAndRun) {
    add(
      'permissionMode',
      agent.capability.trim() == 'codex' ? FieldProblem.codexEditAndRun : null,
    );
    add('allowedCommands', checkCommandLines(agent.allowedCommands));
  }
  return problems;
}

/// Model suggestions per capability (`AGENT_MODEL_SUGGESTIONS`).
const Map<String, List<String>> agentModelSuggestions = {
  'claude': ['fable', 'opus', 'sonnet', 'haiku'],
  'codex': ['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.1-sol', 'gpt-6.1-terra'],
};

/// Model suggestions per provider kind (`PROVIDER_MODEL_SUGGESTIONS`).
const Map<ProviderKind, List<String>> providerModelSuggestions = {
  ProviderKind.anthropic: ['fable', 'opus', 'sonnet', 'haiku'],
  ProviderKind.anthropicCompatible: [
    'qwen3-coder',
    'gpt-oss:20b',
    'gpt-oss:120b',
  ],
  ProviderKind.openai: ['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.1-sol'],
  ProviderKind.openaiCompatible: ['gpt-oss:20b', 'gpt-oss:120b', 'qwen3-coder'],
};

/// Suggestions for the model field: those of the chosen provider, otherwise those of the capability.
List<String> modelSuggestions(
  String capability,
  ModelProviderSummary? provider,
) => provider == null
    ? agentModelSuggestions[capability.trim()] ?? const <String>[]
    : providerModelSuggestions[provider.kind] ?? const <String>[];
