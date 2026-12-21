import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/core/wire.dart';

// Models of the project settings and the workspace administration that the app edits like the web app: repositories,
// teams with agents, team templates, merge and coordinator settings, the Files quota, hosts and model providers.

List<String> _strings(Object? value, String type) => switch (value) {
  final List<Object?> list when list.every((item) => item is String) =>
    list.cast<String>(),
  _ => throw ApiFormatException.shape(type),
};

/// A repository of a project (`Repository`).
class Repository {
  const Repository({
    required this.id,
    required this.url,
    required this.defaultBranch,
    required this.alias,
  });

  factory Repository.fromJson(Object? json) => switch (json) {
    {
      'id': String id,
      'url': String url,
      'defaultBranch': String defaultBranch,
      'alias': String alias,
    }
        when isUuid(id) =>
      Repository(id: id, url: url, defaultBranch: defaultBranch, alias: alias),
    _ => throw ApiFormatException.shape('Repository'),
  };

  final String id;
  final String url;
  final String defaultBranch;
  final String alias;
}

/// The repositories from `GET /api/workspaces/:id/projects/:projectId` (`ProjectDetail`).
List<Repository> repositoriesOfProjectDetail(Object? json) => switch (json) {
  {'repositories': List<Object?> repositories} =>
    repositories.map(Repository.fromJson).toList(),
  _ => throw ApiFormatException.shape('ProjectDetail'),
};

/// How much an agent may do without asking (`PermissionMode`).
enum PermissionMode {
  readOnly('read_only'),
  edit('edit'),
  editAndRun('edit_and_run'),
  full('full');

  const PermissionMode(this.wire);

  final String wire;

  static PermissionMode fromWire(String value) =>
      enumFromWire(values, value, 'PermissionMode', (mode) => mode.wire);
}

/// An agent of a team template or a project team (`Agent`).
class Agent {
  const Agent({
    required this.id,
    required this.name,
    required this.handle,
    required this.rolePrompt,
    required this.capability,
    required this.repositoryAliases,
    required this.permissionMode,
    required this.allowedCommands,
    required this.model,
    this.effort,
    required this.providerId,
  });

  factory Agent.fromJson(Object? json) => switch (json) {
    {
      'id': String id,
      'name': String name,
      'handle': String handle,
      'rolePrompt': String rolePrompt,
      'capability': String capability,
      'repositoryAliases': final Object? aliases,
      'permissions': {
        'mode': String mode,
        'allowedCommands': final Object? commands,
      },
      'model': String? model,
      'providerId': String? providerId,
    }
        when isUuid(id) && (providerId == null || isUuid(providerId)) =>
      Agent(
        id: id,
        name: name,
        handle: handle,
        rolePrompt: rolePrompt,
        capability: capability,
        repositoryAliases: _strings(aliases, 'Agent'),
        permissionMode: PermissionMode.fromWire(mode),
        allowedCommands: _strings(commands, 'Agent'),
        model: model,
        effort: switch (json['effort']) {
          String effort => effort,
          _ => null,
        },
        providerId: providerId,
      ),
    _ => throw ApiFormatException.shape('Agent'),
  };

  final String id;
  final String name;
  final String handle;
  final String rolePrompt;
  final String capability;

  /// Allowed repositories; empty = all repositories of the project.
  final List<String> repositoryAliases;
  final PermissionMode permissionMode;

  /// Approved command prefixes; only used in [PermissionMode.editAndRun].
  final List<String> allowedCommands;

  /// Model of the CLI; `null` = CLI default.
  final String? model;

  /// Reasoning effort; `null` = CLI default.
  final String? effort;

  /// Model provider; `null` = the CLI login on the host.
  final String? providerId;
}

/// A team: a workspace template (`TeamTemplate`) or a team of a project (`ProjectTeam`).
class Team {
  const Team({
    required this.id,
    required this.name,
    required this.handle,
    required this.task,
    required this.goal,
    required this.description,
    required this.workingMode,
    required this.agents,
    this.templateId,
  });

  factory Team.fromJson(Object? json) => switch (json) {
    {
      'id': String id,
      'name': String name,
      'handle': String handle,
      'task': String task,
      'goal': String goal,
      'description': String description,
      'workingMode': String workingMode,
      'agents': List<Object?> agents,
    }
        when isUuid(id) =>
      Team(
        id: id,
        name: name,
        handle: handle,
        task: task,
        goal: goal,
        description: description,
        workingMode: workingMode,
        agents: agents.map(Agent.fromJson).toList(),
        templateId: switch (json['templateId']) {
          final String template when isUuid(template) => template,
          _ => null,
        },
      ),
    _ => throw ApiFormatException.shape('Team'),
  };

  final String id;
  final String name;
  final String handle;
  final String task;
  final String goal;
  final String description;
  final String workingMode;
  final List<Agent> agents;

  /// Template a project team was made from; `null` for templates and when the template was deleted.
  final String? templateId;
}

/// `{"teams": [...]}` or `{"templates": [...]}`.
List<Team> teamsFromJson(Object? json, String key) => switch (json) {
  final Map<Object?, Object?> map when map[key] is List<Object?> =>
    (map[key]! as List<Object?>).map(Team.fromJson).toList(),
  _ => throw ApiFormatException.shape('TeamList'),
};

/// How hello-orca merges pull requests (`MergeMethod`).
enum MergeMethod {
  merge('merge'),
  squash('squash'),
  rebase('rebase');

  const MergeMethod(this.wire);

  final String wire;

  static MergeMethod fromWire(String value) =>
      enumFromWire(values, value, 'MergeMethod', (method) => method.wire);
}

/// Merge settings of a project (`MergeSettings`).
class MergeSettings {
  const MergeSettings({
    required this.mergeOrder,
    required this.mergeMethod,
    required this.membersMayMerge,
    required this.autoMerge,
  });

  factory MergeSettings.fromJson(Object? json) => switch (json) {
    {
      'mergeOrder': final Object? order,
      'mergeMethod': String method,
      'membersMayMerge': bool membersMayMerge,
      'autoMerge': bool autoMerge,
    } =>
      MergeSettings(
        mergeOrder: _strings(order, 'MergeSettings'),
        mergeMethod: MergeMethod.fromWire(method),
        membersMayMerge: membersMayMerge,
        autoMerge: autoMerge,
      ),
    _ => throw ApiFormatException.shape('MergeSettings'),
  };

  final List<String> mergeOrder;
  final MergeMethod mergeMethod;
  final bool membersMayMerge;
  final bool autoMerge;

  Map<String, Object?> toJson() => {
    'mergeOrder': mergeOrder,
    'mergeMethod': mergeMethod.wire,
    'membersMayMerge': membersMayMerge,
    'autoMerge': autoMerge,
  };
}

/// Coordinator settings of a project (`CoordinatorSettings`).
class CoordinatorSettings {
  const CoordinatorSettings({
    required this.planApprovalRequired,
    required this.maxParallelJobs,
    required this.prompt,
    required this.handle,
    required this.capability,
    required this.model,
    this.effort,
    required this.providerId,
  });

  factory CoordinatorSettings.fromJson(Object? json) => switch (json) {
    {
      'planApprovalRequired': bool planApprovalRequired,
      'maxParallelJobs': int maxParallelJobs,
      'prompt': String prompt,
      'handle': String handle,
      'capability': String capability,
      'model': String? model,
      'providerId': String? providerId,
    } =>
      CoordinatorSettings(
        planApprovalRequired: planApprovalRequired,
        maxParallelJobs: maxParallelJobs,
        prompt: prompt,
        handle: handle,
        capability: capability,
        model: model,
        effort: switch (json['effort']) {
          String effort => effort,
          _ => null,
        },
        providerId: providerId,
      ),
    _ => throw ApiFormatException.shape('CoordinatorSettings'),
  };

  final bool planApprovalRequired;
  final int maxParallelJobs;
  final String prompt;
  final String handle;
  final String capability;
  final String? model;
  final String? effort;
  final String? providerId;
}

/// Space limit of the project's Files (`FilesQuota`).
class FilesQuota {
  const FilesQuota({
    required this.quotaBytes,
    required this.isCustom,
    required this.defaultQuotaBytes,
    required this.usedBytes,
  });

  factory FilesQuota.fromJson(Object? json) => switch (json) {
    {
      'quotaBytes': int quotaBytes,
      'isCustom': bool isCustom,
      'defaultQuotaBytes': int defaultQuotaBytes,
      'usedBytes': int usedBytes,
    } =>
      FilesQuota(
        quotaBytes: quotaBytes,
        isCustom: isCustom,
        defaultQuotaBytes: defaultQuotaBytes,
        usedBytes: usedBytes,
      ),
    _ => throw ApiFormatException.shape('FilesQuota'),
  };

  final int quotaBytes;
  final bool isCustom;
  final int defaultQuotaBytes;
  final int usedBytes;
}

/// A host of the workspace, as far as the app needs it to start runners (`Host`).
class HostSummary {
  const HostSummary({
    required this.id,
    required this.name,
    required this.ownerId,
    required this.online,
    required this.maxRunners,
    required this.activeRunners,
  });

  factory HostSummary.fromJson(Object? json) => switch (json) {
    {
      'id': String id,
      'name': String name,
      'ownerId': String ownerId,
      'status': String status,
      'maxRunners': int maxRunners,
      'activeRunners': int activeRunners,
    }
        when isUuid(id) =>
      HostSummary(
        id: id,
        name: name,
        ownerId: ownerId,
        online: status == 'online',
        maxRunners: maxRunners,
        activeRunners: activeRunners,
      ),
    _ => throw ApiFormatException.shape('Host'),
  };

  final String id;
  final String name;
  final String ownerId;
  final bool online;
  final int maxRunners;
  final int activeRunners;

  /// The user can start a runner here now: own host, online, a free slot (like `startableHosts` in the web app).
  bool startableBy(String? userId) =>
      ownerId == userId && online && activeRunners < maxRunners;
}

/// Kind of a model provider (`ModelProviderKind`).
enum ProviderKind {
  anthropic('anthropic'),
  anthropicCompatible('anthropic_compatible'),
  openai('openai'),
  openaiCompatible('openai_compatible');

  const ProviderKind(this.wire);

  final String wire;

  /// The CLI that runs the provider's models.
  String get cli =>
      this == anthropic || this == anthropicCompatible ? 'claude' : 'codex';

  static ProviderKind fromWire(String value) =>
      enumFromWire(values, value, 'ModelProviderKind', (kind) => kind.wire);
}

/// A model provider of the workspace (`ModelProvider`), without secrets.
class ModelProviderSummary {
  const ModelProviderSummary({
    required this.id,
    required this.name,
    required this.kind,
  });

  factory ModelProviderSummary.fromJson(Object? json) => switch (json) {
    {'id': String id, 'name': String name, 'kind': String kind}
        when isUuid(id) =>
      ModelProviderSummary(
        id: id,
        name: name,
        kind: ProviderKind.fromWire(kind),
      ),
    _ => throw ApiFormatException.shape('ModelProvider'),
  };

  final String id;
  final String name;
  final ProviderKind kind;
}
