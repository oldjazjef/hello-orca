import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/core/wire.dart';

/// Nachrichtentypen (`ChatMessageKind`).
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

/// Worauf eine @mention zeigt (`MentionKind`).
enum MentionKind {
  user('user'),
  team('team'),
  agent('agent');

  const MentionKind(this.wire);

  final String wire;

  static MentionKind fromWire(String value) =>
      enumFromWire(values, value, 'MentionKind', (kind) => kind.wire);
}

/// Zustand einer Frage eines Agents (`QuestionStatus`).
enum QuestionStatus {
  pending('pending'),
  answered('answered'),
  closed('closed');

  const QuestionStatus(this.wire);

  final String wire;

  static QuestionStatus fromWire(String value) =>
      enumFromWire(values, value, 'QuestionStatus', (status) => status.wire);
}

/// Eine @mention in einer Nachricht (`Mention`).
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

/// Frage eines Agents (`ChatQuestion`), wenn die Nachricht eine `ask_human`-Frage ist.
class ChatQuestion {
  const ChatQuestion({required this.status, required this.answerMessageId});

  factory ChatQuestion.fromJson(Object? json) => switch (json) {
    {'status': String status, 'answerMessageId': String? answerMessageId}
        when answerMessageId == null || isUuid(answerMessageId) =>
      ChatQuestion(
        status: QuestionStatus.fromWire(status),
        answerMessageId: answerMessageId,
      ),
    _ => throw ApiFormatException.shape('ChatQuestion'),
  };

  final QuestionStatus status;
  final String? answerMessageId;
}

/// Bildtypen, die der Chat anzeigt (`ImageMimeType`; kein SVG).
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

/// Ein Bild an einer Nachricht (`ChatAttachment`); die Bytes liefert `GET .../attachments/:attachmentId`.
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

/// Ein Bild aus einem Job-Thread (`ThreadImage`), für die Vorschau an der Job-Karte im Hauptkanal.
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

  /// Die Thread-Wurzel (die auslösende Nachricht des Jobs).
  final String threadId;
  final String messageId;
  final ChatAttachment attachment;
}

/// Antwort von `GET .../thread-images` (`ThreadImageListResponse`), aufsteigend nach Zeit.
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

/// Eine Nachricht im Projekt-Chat (`ChatMessage`).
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
    required this.createdAt,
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
        createdAt: parseIsoTimestamp(createdAt),
      ),
    _ => throw ApiFormatException.shape('ChatMessage'),
  };

  final String id;
  final String projectId;

  /// `null` im Hauptkanal, sonst die ID der Thread-Wurzel (die auslösende Nachricht eines Jobs).
  final String? threadId;
  final ChatMessageKind kind;
  final String? authorUserId;
  final String? authorName;
  final String? authorAgentId;
  final String body;
  final List<Mention> mentions;
  final String? jobId;
  final ChatQuestion? question;
  final String? planId;

  /// Bilder der Nachricht (z. B. Screenshots eines Agents); meist leer.
  final List<ChatAttachment> attachments;
  final DateTime createdAt;
}

/// Antwort von `GET .../messages`: aufsteigend sortiert; `nextCursor` holt ältere Nachrichten.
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

/// Ein Vorschlag für die @mention-Vervollständigung (`MentionCandidate`).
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

/// Antwort von `GET .../mention-candidates`.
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

/// Body von `POST .../messages` (`PostMessageRequest`). Mit `threadId` landet die Nachricht im Job-Thread.
class PostMessageRequest {
  const PostMessageRequest({required this.body, this.threadId});

  final String body;
  final String? threadId;

  Map<String, Object?> toJson() => {'body': body, 'threadId': threadId};
}
