import 'package:orca_mobile/src/api/models/jobs.dart';
import 'package:orca_mobile/src/api/models/knowledge_graph.dart';
import 'package:orca_mobile/src/api/models/references.dart';
import 'package:orca_mobile/src/api/models/review.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/core/wire.dart';

/// Message kinds (`ChatMessageKind`).
enum ChatMessageKind {
  human('human'),
  agent('agent'),
  jobStatus('job_status'),
  system('system');

  const ChatMessageKind(this.wire);

  final String wire;

  static ChatMessageKind fromWire(String value) =>
      enumFromWire(values, value, 'ChatMessageKind', (kind) => kind.wire);
}

/// What an @mention points to (`MentionKind`).
enum MentionKind {
  user('user'),
  team('team'),
  agent('agent');

  const MentionKind(this.wire);

  final String wire;

  static MentionKind fromWire(String value) =>
      enumFromWire(values, value, 'MentionKind', (kind) => kind.wire);
}

/// State of a question from an agent (`QuestionStatus`).
enum QuestionStatus {
  pending('pending'),
  answered('answered'),
  closed('closed');

  const QuestionStatus(this.wire);

  final String wire;

  static QuestionStatus fromWire(String value) =>
      enumFromWire(values, value, 'QuestionStatus', (status) => status.wire);
}

/// An @mention in a message (`Mention`).
class Mention {
  const Mention({required this.kind, required this.id, required this.handle});

  factory Mention.fromJson(Object? json) => switch (json) {
    {'kind': String kind, 'id': String id, 'handle': String handle}
        when isUuid(id) =>
      Mention(kind: MentionKind.fromWire(kind), id: id, handle: handle),
    _ => throw ApiFormatException.shape('Mention'),
  };

  final MentionKind kind;
  final String id;
  final String handle;
}

/// A predefined answer to a question (`QuestionOption`): short title and one sentence on what happens then.
class QuestionOption {
  const QuestionOption({required this.label, required this.description});

  factory QuestionOption.fromJson(Object? json) => switch (json) {
    {'label': String label, 'description': String description} =>
      QuestionOption(label: label, description: description),
    {'label': String label} => QuestionOption(label: label, description: ''),
    _ => throw ApiFormatException.shape('QuestionOption'),
  };

  final String label;
  final String description;
}

/// A question from an agent or the coordinator (`ChatQuestion`) if the message is an `ask_human` question. It appears
/// in the thread and as a copy (`mirror`) in the main chat; it can be answered in either place. Older servers send
/// only `status` and `answerMessageId`.
class ChatQuestion {
  const ChatQuestion({
    required this.status,
    required this.answerMessageId,
    this.id,
    this.options = const <QuestionOption>[],
    this.recommended,
    this.choice,
    this.answerText,
    this.answeredBy,
    this.threadId,
    this.mirror = false,
    this.review,
  });

  factory ChatQuestion.fromJson(Object? json) => switch (json) {
    {'status': String status, 'answerMessageId': String? answerMessageId}
        when answerMessageId == null || isUuid(answerMessageId) =>
      ChatQuestion(
        status: QuestionStatus.fromWire(status),
        answerMessageId: answerMessageId,
        id: _uuidOrNull(json['id']),
        options: switch (json['options']) {
          final List<Object?> options =>
            options.map(QuestionOption.fromJson).toList(),
          _ => const <QuestionOption>[],
        },
        recommended: switch (json['recommended']) {
          final int index => index,
          _ => null,
        },
        choice: switch (json['choice']) {
          final int index => index,
          _ => null,
        },
        answerText: switch (json['answerText']) {
          final String text => text,
          _ => null,
        },
        answeredBy: switch (json['answeredBy']) {
          final String name => name,
          _ => null,
        },
        threadId: _uuidOrNull(json['threadId']),
        mirror: json['mirror'] == true,
        review: switch (json['review']) {
          null => null,
          final Object review => ImageReview.fromJson(review),
        },
      ),
    _ => throw ApiFormatException.shape('ChatQuestion'),
  };

  final QuestionStatus status;
  final String? answerMessageId;

  /// ID of the question (for `POST …/questions/:questionId/answer`); `null` for older servers.
  final String? id;

  /// Predefined answers (2 to 4); empty if only a free answer is possible.
  final List<QuestionOption> options;

  /// Index of the recommended option.
  final int? recommended;

  /// Index of the chosen option once answered.
  final int? choice;

  /// Free text of the answer.
  final String? answerText;

  /// Who answered.
  final String? answeredBy;

  /// Thread of the question (root of the job).
  final String? threadId;

  /// `true` for the copy in the main chat.
  final bool mirror;

  /// Images to review (`request_review`); `null` for an ordinary question.
  final ImageReview? review;

  /// Answering is only possible while the question is open and the server provides its ID.
  bool get canAnswer => status == QuestionStatus.pending && id != null;
}

String? _uuidOrNull(Object? value) =>
    value is String && isUuid(value) ? value : null;

/// Image types the chat displays (`ImageMimeType`; no SVG).
enum ImageMimeType {
  png('image/png'),
  jpeg('image/jpeg'),
  gif('image/gif'),
  webp('image/webp');

  const ImageMimeType(this.wire);

  final String wire;

  static ImageMimeType fromWire(String value) =>
      enumFromWire(values, value, 'ImageMimeType', (type) => type.wire);
}

/// An image on a message (`ChatAttachment`); the bytes come from `GET .../attachments/:attachmentId`.
class ChatAttachment {
  const ChatAttachment({
    required this.id,
    required this.mimeType,
    required this.fileName,
    required this.sizeBytes,
  });

  factory ChatAttachment.fromJson(Object? json) => switch (json) {
    {
      'id': String id,
      'mimeType': String mimeType,
      'fileName': String fileName,
      'sizeBytes': int sizeBytes,
    }
        when isUuid(id) && sizeBytes >= 0 =>
      ChatAttachment(
        id: id,
        mimeType: ImageMimeType.fromWire(mimeType),
        fileName: fileName,
        sizeBytes: sizeBytes,
      ),
    _ => throw ApiFormatException.shape('ChatAttachment'),
  };

  final String id;
  final ImageMimeType mimeType;
  final String fileName;
  final int sizeBytes;
}

/// A file on a message (`ChatFile`): it lives in the project's Files; `fileId` is `null` if it has meanwhile been
/// deleted there. The bytes come from `GET .../files/:fileId/content`.
class ChatFile {
  const ChatFile({
    required this.fileId,
    required this.path,
    required this.fileName,
    required this.mimeType,
    required this.sizeBytes,
  });

  factory ChatFile.fromJson(Object? json) => switch (json) {
    {
      'fileId': String? fileId,
      'path': String path,
      'fileName': String fileName,
      'mimeType': String mimeType,
      'sizeBytes': int sizeBytes,
    }
        when (fileId == null || isUuid(fileId)) && sizeBytes >= 0 =>
      ChatFile(
        fileId: fileId,
        path: path,
        fileName: fileName,
        mimeType: mimeType,
        sizeBytes: sizeBytes,
      ),
    _ => throw ApiFormatException.shape('ChatFile'),
  };

  final String? fileId;
  final String path;
  final String fileName;
  final String mimeType;
  final int sizeBytes;

  /// Whether the app shows the file as an image (PNG, JPEG, GIF, WebP; no SVG).
  bool get isPreviewImage =>
      fileId != null &&
      const {
        'image/png',
        'image/jpeg',
        'image/gif',
        'image/webp',
      }.contains(mimeType.split(';').first.trim().toLowerCase());
}

/// An image from a job thread (`ThreadImage`), for the preview on the job card in the main channel.
class ThreadImage {
  const ThreadImage({
    required this.threadId,
    required this.messageId,
    required this.attachment,
  });

  factory ThreadImage.fromJson(Object? json) => switch (json) {
    {
      'threadId': String threadId,
      'messageId': String messageId,
      'attachment': Object? attachment,
    }
        when isUuid(threadId) && isUuid(messageId) =>
      ThreadImage(
        threadId: threadId,
        messageId: messageId,
        attachment: ChatAttachment.fromJson(attachment),
      ),
    _ => throw ApiFormatException.shape('ThreadImage'),
  };

  /// The thread root (the message that triggered the job).
  final String threadId;
  final String messageId;
  final ChatAttachment attachment;
}

/// Response of `GET .../thread-images` (`ThreadImageListResponse`), ascending by time.
class ThreadImageListResponse {
  const ThreadImageListResponse({required this.images});

  factory ThreadImageListResponse.fromJson(Object? json) => switch (json) {
    {'images': List<Object?> images} => ThreadImageListResponse(
      images: images.map(ThreadImage.fromJson).toList(),
    ),
    _ => throw ApiFormatException.shape('ThreadImageListResponse'),
  };

  final List<ThreadImage> images;
}

/// A message in the project chat (`ChatMessage`).
class ChatMessage {
  const ChatMessage({
    required this.id,
    required this.projectId,
    required this.threadId,
    required this.kind,
    required this.authorUserId,
    required this.authorName,
    required this.authorAgentId,
    required this.body,
    required this.mentions,
    required this.jobId,
    required this.question,
    required this.planId,
    required this.attachments,
    required this.files,
    required this.createdAt,
    this.chatId,
    this.knowledgeHint,
  });

  factory ChatMessage.fromJson(Object? json) => switch (json) {
    {
      'id': String id,
      'projectId': String projectId,
      'threadId': String? threadId,
      'kind': String kind,
      'authorUserId': String? authorUserId,
      'authorName': String? authorName,
      'authorAgentId': String? authorAgentId,
      'body': String body,
      'mentions': List<Object?> mentions,
      'jobId': String? jobId,
      'question': Object? question,
      'planId': String? planId,
      'attachments': List<Object?> attachments,
      'files': List<Object?> files,
      'createdAt': String createdAt,
    }
        when isUuid(id) &&
            isUuid(projectId) &&
            (threadId == null || isUuid(threadId)) &&
            (authorUserId == null || isUuid(authorUserId)) &&
            (authorAgentId == null || isUuid(authorAgentId)) &&
            (jobId == null || isUuid(jobId)) &&
            (planId == null || isUuid(planId)) &&
            isIsoTimestamp(createdAt) =>
      ChatMessage(
        id: id,
        projectId: projectId,
        threadId: threadId,
        kind: ChatMessageKind.fromWire(kind),
        authorUserId: authorUserId,
        authorName: authorName,
        authorAgentId: authorAgentId,
        body: body,
        mentions: mentions.map(Mention.fromJson).toList(),
        jobId: jobId,
        question: question == null ? null : ChatQuestion.fromJson(question),
        planId: planId,
        attachments: attachments.map(ChatAttachment.fromJson).toList(),
        files: files.map(ChatFile.fromJson).toList(),
        createdAt: parseIsoTimestamp(createdAt),
        chatId: _chatIdOf(json),
        knowledgeHint: KnowledgeHint.tryParse(json['knowledgeHint']),
      ),
    _ => throw ApiFormatException.shape('ChatMessage'),
  };

  final String id;
  final String projectId;

  /// `null` in the main channel, otherwise the ID of the thread root (the message that triggered a job).
  final String? threadId;

  /// The message's separate chat (in the web app); `null` = main chat. The app shows only the main chat.
  final String? chatId;

  static String? _chatIdOf(Object? json) {
    if (json is Map) {
      final value = json['chatId'];
      if (value is String && isUuid(value)) {
        return value;
      }
    }
    return null;
  }

  final ChatMessageKind kind;
  final String? authorUserId;
  final String? authorName;
  final String? authorAgentId;
  final String body;
  final List<Mention> mentions;
  final String? jobId;
  final ChatQuestion? question;
  final String? planId;

  /// The "Related knowledge" card of a system message; `null` for other messages and when the card cannot be read
  /// (then [body] stands in as text).
  final KnowledgeHint? knowledgeHint;

  /// Images of the message (e.g. screenshots from an agent); usually empty.
  final List<ChatAttachment> attachments;

  /// Files from Files that a human attached.
  final List<ChatFile> files;
  final DateTime createdAt;

  /// The main-chat copy of a question that is no longer open (answered or closed). The work has moved on in its
  /// thread then; the copy would otherwise stay at the bottom of the main chat as if it still waited. The question and
  /// its answer remain in the thread, the job card shows the progress.
  bool get isSettledQuestionCopy {
    final question = this.question;
    return question != null &&
        question.mirror &&
        question.status != QuestionStatus.pending;
  }
}

/// Response of `GET .../messages`: sorted ascending; `nextCursor` fetches older messages.
class ChatMessageListResponse {
  const ChatMessageListResponse({
    required this.messages,
    required this.nextCursor,
  });

  factory ChatMessageListResponse.fromJson(Object? json) => switch (json) {
    {'messages': List<Object?> messages, 'nextCursor': String? nextCursor} =>
      ChatMessageListResponse(
        messages: messages.map(ChatMessage.fromJson).toList(),
        nextCursor: nextCursor,
      ),
    _ => throw ApiFormatException.shape('ChatMessageListResponse'),
  };

  final List<ChatMessage> messages;
  final String? nextCursor;
}

/// A suggestion for @mention completion (`MentionCandidate`).
class MentionCandidate {
  const MentionCandidate({
    required this.kind,
    required this.handle,
    required this.label,
    required this.detail,
  });

  factory MentionCandidate.fromJson(Object? json) => switch (json) {
    {
      'kind': String kind,
      'handle': String handle,
      'label': String label,
      'detail': String? detail,
    } =>
      MentionCandidate(
        kind: MentionKind.fromWire(kind),
        handle: handle,
        label: label,
        detail: detail,
      ),
    _ => throw ApiFormatException.shape('MentionCandidate'),
  };

  final MentionKind kind;
  final String handle;
  final String label;
  final String? detail;
}

/// Response of `GET .../mention-candidates`.
class MentionCandidateListResponse {
  const MentionCandidateListResponse({required this.candidates});

  factory MentionCandidateListResponse.fromJson(Object? json) => switch (json) {
    {'candidates': List<Object?> candidates} => MentionCandidateListResponse(
      candidates: candidates.map(MentionCandidate.fromJson).toList(),
    ),
    _ => throw ApiFormatException.shape('MentionCandidateListResponse'),
  };

  final List<MentionCandidate> candidates;
}

/// What a context mention points to (`ContextMentionKind`): `@ref:<slug>`, `@board:<key>`,
/// `@file:<path>`, `@job:<number>`.
enum ContextMentionKind {
  ref('ref'),
  board('board'),
  file('file'),
  job('job');

  const ContextMentionKind(this.wire);

  final String wire;

  static ContextMentionKind fromWire(String value) =>
      enumFromWire(values, value, 'ContextMentionKind', (kind) => kind.wire);
}

/// A suggestion for `@ref:`, `@board:`, `@file:` or `@job:` (`ContextMentionCandidate`).
class ContextMentionCandidate {
  const ContextMentionCandidate({
    required this.kind,
    required this.key,
    required this.label,
    this.detail,
    this.referenceKind,
    this.elementCount,
    this.jobStatus,
  });

  factory ContextMentionCandidate.fromJson(Object? json) => switch (json) {
    {
      'kind': String kind,
      'key': String key,
      'label': String label,
      'detail': String? detail,
    } =>
      ContextMentionCandidate(
        kind: ContextMentionKind.fromWire(kind),
        key: key,
        label: label,
        detail: detail,
        referenceKind: switch (json['referenceKind']) {
          final String wire => ReferenceKind.fromWire(wire),
          _ => null,
        },
        elementCount: switch (json['elementCount']) {
          final int count => count,
          _ => null,
        },
        jobStatus: switch (json['jobStatus']) {
          final String wire => JobStatus.fromWire(wire),
          _ => null,
        },
      ),
    _ => throw ApiFormatException.shape('ContextMentionCandidate'),
  };

  final ContextMentionKind kind;

  /// The part after the colon: reference slug, board key, path in Files or job number.
  final String key;

  /// Reference name, board name, file name or the job's short title.
  final String label;

  /// Help text in English (fallback): reference kind, element count or the job's agent.
  final String? detail;
  final ReferenceKind? referenceKind;
  final int? elementCount;
  final JobStatus? jobStatus;

  /// What is inserted after the `@`, e.g. `ref:mira`; a path that would not be read back as typed is quoted
  /// (`contextMentionToken` in the protocol).
  String get token =>
      kind == ContextMentionKind.file && _quotedPath.hasMatch(key)
      ? '${kind.wire}:"$key"'
      : '${kind.wire}:$key';

  static final RegExp _quotedPath = RegExp(r'''\s|[.,;:!?)\]}>'`*_]$''');
}

/// Response of `GET .../context-mention-candidates`.
class ContextMentionCandidateListResponse {
  const ContextMentionCandidateListResponse({required this.candidates});

  factory ContextMentionCandidateListResponse.fromJson(
    Object? json,
  ) => switch (json) {
    {'candidates': List<Object?> candidates} =>
      ContextMentionCandidateListResponse(
        candidates: candidates.map(ContextMentionCandidate.fromJson).toList(),
      ),
    _ => throw ApiFormatException.shape('ContextMentionCandidateListResponse'),
  };

  final List<ContextMentionCandidate> candidates;
}

/// Body of `POST .../messages` (`PostMessageRequest`). With `threadId` the message lands in the job thread.
class PostMessageRequest {
  const PostMessageRequest({
    required this.body,
    this.threadId,
    this.chatId,
    this.fileIds = const <String>[],
  });

  final String body;
  final String? threadId;

  /// Separate chat in which the message lands (`null` = main chat); ignored in a thread.
  final String? chatId;

  /// Files from Files (uploaded beforehand with `PUT .../chat-uploads`), at most ten.
  final List<String> fileIds;

  Map<String, Object?> toJson() => {
    'body': body,
    'threadId': threadId,
    // Older servers do not know `chatId`; send it only for a separate chat.
    if (chatId != null && threadId == null) 'chatId': chatId,
    'fileIds': fileIds,
  };
}

/// Response of `PUT .../chat-uploads` (`ProjectFile`, here only the fields the chat needs).
class UploadedFile {
  const UploadedFile({
    required this.id,
    required this.path,
    required this.mimeType,
    required this.sizeBytes,
  });

  factory UploadedFile.fromJson(Object? json) => switch (json) {
    {
      'id': String id,
      'path': String path,
      'mimeType': String mimeType,
      'sizeBytes': int sizeBytes,
    }
        when isUuid(id) && sizeBytes >= 0 =>
      UploadedFile(
        id: id,
        path: path,
        mimeType: mimeType,
        sizeBytes: sizeBytes,
      ),
    _ => throw ApiFormatException.shape('ProjectFile'),
  };

  final String id;
  final String path;
  final String mimeType;
  final int sizeBytes;
}
