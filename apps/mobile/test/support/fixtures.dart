// Example API responses (shaped like the Zod schemas in `packages/protocol`). Tests copy and modify them.

const String userId = '6f1c1e2a-3b4c-4d5e-8f60-718293a4b5c6';
const String workspaceId = '2a3b4c5d-6e7f-4081-9a2b-3c4d5e6f7081';
const String projectId = '7b8c9d0e-1f20-4324-8526-7a8b9c0d1e2f';
const String jobId = '8c9d0e1f-2031-4435-8637-8b9c0d1e2f30';
const String messageId = '9d0e1f20-3142-4546-8748-9c0d1e2f3041';
const String threadId = 'ad1f2031-4253-4657-8859-ad1e2f304152';
const String planId = 'be203142-5364-4768-8960-be2f30415263';
const String runnerId = 'cf314253-6475-4879-8a71-cf3041526374';
const String hostId = 'd0425364-7586-498a-8b82-d04152637485';
const String changeSetId = 'e1536475-8697-4a9b-8c93-e15263748596';
const String timestamp = '2026-01-02T03:04:05.000Z';

Map<String, Object?> userJson({String id = userId}) => {
  'id': id,
  'email': 'anna@example.org',
  'displayName': 'Anna',
  'isInstanceAdmin': false,
};

Map<String, Object?> workspaceJson() => {
  'id': workspaceId,
  'name': 'Team Alpha',
  'role': 'member',
};

Map<String, Object?> projectJson({String? archivedAt}) => {
  'id': projectId,
  'workspaceId': workspaceId,
  'name': 'hello-orca Core',
  'description': 'Kern',
  'createdAt': timestamp,
  'archivedAt': archivedAt,
};

Map<String, Object?> mentionJson() => {
  'kind': 'agent',
  'id': userId,
  'handle': 'code',
};

Map<String, Object?> messageJson({
  String kind = 'human',
  String? threadIdValue,
  String? jobIdValue,
  String? planIdValue,
  Map<String, Object?>? question,
  String body = 'Hello @code',
  String? authorName = 'Anna',
  List<Map<String, Object?>> attachments = const [],
  List<Map<String, Object?>> files = const [],
  Object? knowledgeHint,
}) => {
  'id': messageId,
  'projectId': projectId,
  'threadId': threadIdValue,
  'kind': kind,
  'authorUserId': kind == 'human' ? userId : null,
  'authorName': authorName,
  'authorAgentId': kind == 'agent' ? userId : null,
  'body': body,
  'mentions': [mentionJson()],
  'jobId': jobIdValue,
  'question': question,
  'planId': planIdValue,
  'knowledgeHint': knowledgeHint,
  'attachments': attachments,
  'files': files,
  'createdAt': timestamp,
};

/// A file in Files as an image of a review or reference.
Map<String, Object?> projectImageJson(String id, String path) => {
  'id': id,
  'projectId': projectId,
  'path': path,
  'mimeType': 'image/png',
  'sizeBytes': 3,
  'sha256': 'a' * 64,
  'updatedBy': {
    'kind': 'agent',
    'jobId': null,
    'jobNumber': 3,
    'name': 'Agent artist',
  },
  'createdAt': timestamp,
  'updatedAt': timestamp,
};

const String reviewQuestionId = 'abababab-abab-4bab-8bab-abababababab';
const String referenceImageId = '11111111-1111-4111-8111-111111111111';
const String firstResultId = '22222222-2222-4222-8222-222222222222';
const String secondResultId = '33333333-3333-4333-8333-333333333333';

/// An image review with one reference image and two results.
Map<String, Object?> reviewQuestionJson({
  String status = 'pending',
  String? answerText,
  List<Map<String, Object?>>? verdicts,
}) => {
  'id': reviewQuestionId,
  'status': status,
  'answerMessageId': null,
  'options': const <Object?>[],
  'recommended': null,
  'choice': null,
  'answerText': answerText,
  'answeredBy': status == 'answered' ? 'Anna' : null,
  'threadId': threadId,
  'mirror': true,
  'review': {
    'reference': {
      'slug': 'mira',
      'name': 'Mira',
      'images': [
        projectImageJson(referenceImageId, 'references/mira/front.png'),
      ],
    },
    'images': [
      projectImageJson(firstResultId, 'art/run-1.png'),
      projectImageJson(secondResultId, 'art/run-2.png'),
    ],
    'verdicts': verdicts,
  },
};

const String attachmentId = '0f1e2d3c-4b5a-4968-8776-655443322110';

Map<String, Object?> attachmentJson({String mimeType = 'image/png'}) => {
  'id': attachmentId,
  'mimeType': mimeType,
  'fileName': 'screenshot.png',
  'sizeBytes': 1234,
};

Map<String, Object?> jobJson({String status = 'running'}) => {
  'id': jobId,
  'projectId': projectId,
  'number': 142,
  'agentId': userId,
  'agentHandle': 'code',
  'agentName': 'Code-Agent',
  'teamId': null,
  'teamName': 'Code',
  'instruction': 'Fix the bug',
  'repositoryAliases': ['backend', 'web'],
  'createdById': userId,
  'createdByName': 'Anna',
  'priority': 0,
  'status': status,
  'runnerId': runnerId,
  'hostName': 'laptop',
  'runnerOwnerName': 'Anna',
  'queueReason': null,
  'error': null,
  'threadRootMessageId': threadId,
  'branch': 'orca/job-142',
  'retryOfJobId': null,
  'requestedByJobId': null,
  'coordinator': false,
  'createdAt': timestamp,
  'startedAt': timestamp,
  'finishedAt': null,
  'model': null,
  'attempt': 1,
  'activity': null,
  'latestReply': null,
  'changeSetStatus': null,
  'usageLimitUntil': null,
  'waitingForLogin': null,
  'reviewsJobId': null,
  'closedAt': null,
  'closeReason': null,
};

Map<String, Object?> changeSetJson({
  String status = 'open',
  bool canApprove = true,
}) => {
  'id': changeSetId,
  'jobId': jobId,
  'status': status,
  'mergeMethod': 'squash',
  'approvedById': null,
  'approvedByName': null,
  'approvedAt': null,
  'mergedAt': null,
  'error': null,
  'mergeableByOrca': true,
  'canApprove': canApprove,
  'canResolveConflicts': false,
};

Map<String, Object?> jobDetailJson() => {
  ...jobJson(),
  'repositories': [
    {
      'alias': 'backend',
      'branch': 'orca/job-142',
      'pushed': true,
      'commitCount': 2,
      'pullRequestUrl': 'https://github.com/acme/backend/pull/7',
      'compareUrl': null,
      'error': null,
      'prNumber': 7,
      'prState': 'open',
      'mergeable': true,
      'mergeCommitSha': null,
      'mergeError': null,
      'mergeOrder': 0,
    },
  ],
  'changeSet': changeSetJson(),
  'summaryLength': null,
};

Map<String, Object?> planJson({
  String status = 'proposed',
  bool canApprove = true,
}) => {
  'id': planId,
  'projectId': projectId,
  'coordinatorJobId': jobId,
  'coordinatorJobNumber': 141,
  'messageId': messageId,
  'status': status,
  'summary': 'Two subtasks',
  'requestedByName': 'Anna',
  'approvedByName': null,
  'approvedAt': null,
  'createdAt': timestamp,
  'tasks': [
    {
      'key': 'api',
      'target': 'code',
      'targetName': 'Code-Agent',
      'instruction': 'Adjust the API',
      'repositories': ['backend'],
      'dependsOn': <String>[],
      'jobId': null,
      'jobNumber': null,
      'jobStatus': null,
      'queueReason': null,
    },
  ],
  'canEdit': status == 'proposed',
  'canApprove': canApprove,
};

Map<String, Object?> runnerJson({String state = 'running'}) => {
  'id': runnerId,
  'projectId': projectId,
  'hostId': hostId,
  'hostName': 'laptop',
  'ownerId': userId,
  'ownerName': 'Anna',
  'policy': 'own_only',
  'state': state,
  'error': null,
  'createdAt': timestamp,
  'stoppedAt': null,
  'lastHeartbeatAt': timestamp,
};
