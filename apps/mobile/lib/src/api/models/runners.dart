import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/core/wire.dart';

/// Wer einen Runner nutzen darf (`RunnerPolicy`).
enum RunnerPolicy {
  ownOnly('own_only'),
  approval('approval'),
  everyone('everyone');

  const RunnerPolicy(this.wire);

  final String wire;

  static RunnerPolicy fromWire(String value) =>
      enumFromWire(values, value, 'RunnerPolicy', (policy) => policy.wire);
}

/// Zustand eines Runners (`RunnerState`).
enum RunnerState {
  starting('starting'),
  running('running'),
  stopped('stopped'),
  failed('failed');

  const RunnerState(this.wire);

  final String wire;

  static RunnerState fromWire(String value) =>
      enumFromWire(values, value, 'RunnerState', (state) => state.wire);
}

/// Ein Runner eines Projekts (`Runner`): Container auf einem Host, im Besitz eines Benutzers.
class Runner {
  const Runner({
    required this.id,
    required this.projectId,
    required this.hostId,
    required this.hostName,
    required this.ownerId,
    required this.ownerName,
    required this.policy,
    required this.state,
    required this.error,
    required this.createdAt,
    required this.stoppedAt,
    required this.lastHeartbeatAt,
  });

  factory Runner.fromJson(Object? json) => switch (json) {
    {
      'id': String id,
      'projectId': String projectId,
      'hostId': String hostId,
      'hostName': String hostName,
      'ownerId': String ownerId,
      'ownerName': String ownerName,
      'policy': String policy,
      'state': String state,
      'error': String? error,
      'createdAt': String createdAt,
      'stoppedAt': String? stoppedAt,
      'lastHeartbeatAt': String? lastHeartbeatAt,
    }
        when isUuid(id) &&
            isUuid(projectId) &&
            isUuid(hostId) &&
            isUuid(ownerId) &&
            isIsoTimestamp(createdAt) &&
            (stoppedAt == null || isIsoTimestamp(stoppedAt)) &&
            (lastHeartbeatAt == null || isIsoTimestamp(lastHeartbeatAt)) =>
      Runner(
        id: id,
        projectId: projectId,
        hostId: hostId,
        hostName: hostName,
        ownerId: ownerId,
        ownerName: ownerName,
        policy: RunnerPolicy.fromWire(policy),
        state: RunnerState.fromWire(state),
        error: error,
        createdAt: parseIsoTimestamp(createdAt),
        stoppedAt: stoppedAt == null ? null : parseIsoTimestamp(stoppedAt),
        lastHeartbeatAt: lastHeartbeatAt == null
            ? null
            : parseIsoTimestamp(lastHeartbeatAt),
      ),
    _ => throw ApiFormatException.shape('Runner'),
  };

  final String id;
  final String projectId;
  final String hostId;
  final String hostName;
  final String ownerId;
  final String ownerName;
  final RunnerPolicy policy;
  final RunnerState state;
  final String? error;
  final DateTime createdAt;
  final DateTime? stoppedAt;
  final DateTime? lastHeartbeatAt;
}

/// Antwort von `GET .../runners`.
class RunnerListResponse {
  const RunnerListResponse({required this.runners});

  factory RunnerListResponse.fromJson(Object? json) => switch (json) {
    {'runners': List<Object?> runners} => RunnerListResponse(
      runners: runners.map(Runner.fromJson).toList(),
    ),
    _ => throw ApiFormatException.shape('RunnerListResponse'),
  };

  final List<Runner> runners;
}
