import 'dart:math' as math;
import 'dart:ui' show Offset, Rect, Size;

import 'package:orca_mobile/src/api/models/files.dart';
import 'package:orca_mobile/src/api/models/knowledge.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/core/wire.dart';

/// Content of a board element (`BoardElementData`), discriminated by `kind`.
sealed class BoardElementData {
  const BoardElementData();

  factory BoardElementData.fromJson(Object? json) => switch (json) {
    {
      'kind': 'stroke',
      'x': num x,
      'y': num y,
      'points': List<Object?> points,
      'color': String color,
      'size': num size,
    } =>
      BoardStroke(
        origin: Offset(x.toDouble(), y.toDouble()),
        points: points.map(_pointOf).toList(),
        color: parseBoardColor(color),
        size: size.toDouble(),
      ),
    {
      'kind': 'shape',
      'shape': String shape,
      'x': num x,
      'y': num y,
      'w': num w,
      'h': num h,
      'color': String color,
      'size': num size,
    } =>
      BoardShape(
        shape: BoardShapeKind.fromWire(shape),
        x: x.toDouble(),
        y: y.toDouble(),
        w: w.toDouble(),
        h: h.toDouble(),
        color: parseBoardColor(color),
        fill: switch (json['fill']) {
          String fill => parseBoardColor(fill),
          _ => null,
        },
        size: size.toDouble(),
      ),
    {
      'kind': 'text',
      'x': num x,
      'y': num y,
      'text': String text,
      'fontSize': num fontSize,
      'color': String color,
    } =>
      BoardText(
        x: x.toDouble(),
        y: y.toDouble(),
        width: switch (json['w']) {
          num w => w.toDouble(),
          _ => null,
        },
        text: text,
        fontSize: fontSize.toDouble(),
        color: parseBoardColor(color),
      ),
    {
      'kind': 'note',
      'x': num x,
      'y': num y,
      'w': num w,
      'h': num h,
      'text': String text,
      'color': String color,
    } =>
      BoardNote(
        rect: Rect.fromLTWH(
          x.toDouble(),
          y.toDouble(),
          w.toDouble(),
          h.toDouble(),
        ),
        text: text,
        color: parseBoardColor(color),
      ),
    {
      'kind': 'image',
      'x': num x,
      'y': num y,
      'w': num w,
      'h': num h,
      'fileId': String fileId,
    }
        when isUuid(fileId) =>
      BoardImage(
        rect: Rect.fromLTWH(
          x.toDouble(),
          y.toDouble(),
          w.toDouble(),
          h.toDouble(),
        ),
        fileId: fileId,
        path: switch (json['path']) {
          String path => path,
          _ => null,
        },
      ),
    {
      'kind': 'knowledge',
      'x': num x,
      'y': num y,
      'w': num w,
      'h': num h,
      'entryId': String entryId,
    }
        when isUuid(entryId) =>
      BoardKnowledge(
        rect: Rect.fromLTWH(
          x.toDouble(),
          y.toDouble(),
          w.toDouble(),
          h.toDouble(),
        ),
        entryId: entryId,
        entryKind: switch (json['entryKind']) {
          final String kind => KnowledgeKind.fromWire(kind),
          _ => KnowledgeKind.fact,
        },
        title: switch (json['title']) {
          final String title => title,
          _ => '',
        },
      ),
    {'kind': 'comment', 'x': num x, 'y': num y, 'text': String text} =>
      BoardComment(
        position: Offset(x.toDouble(), y.toDouble()),
        text: text,
        resolved: json['resolved'] == true,
        replies: switch (json['replies']) {
          List<Object?> replies => replies.map(BoardReply.fromJson).toList(),
          _ => const <BoardReply>[],
        },
      ),
    _ => throw ApiFormatException.shape('BoardElementData'),
  };

  /// Area the element covers on the board (for fitting the view).
  Rect get bounds;

  /// The element as sent to the server (`BoardElementData`), e.g. for a `create` operation.
  Map<String, Object?> toJson();

  /// Top left anchor (`x`/`y` on the wire); moving an element changes only this.
  Offset get anchor;

  /// The element moved by [delta].
  BoardElementData moved(Offset delta);

  /// Is the board point on the element? [tolerance] in board coordinates (like `hits` in the web app).
  bool hits(Offset point, double tolerance) =>
      bounds.inflate(tolerance).contains(point);
}

/// Color as `#rrggbb` (the wire form of [parseBoardColor]).
String boardColorWire(int color) =>
    '#${(color & 0xFFFFFF).toRadixString(16).padLeft(6, '0')}';

/// Rounds a coordinate to a tenth (keeps requests small).
double _round(double value) => (value * 10).roundToDouble() / 10;

/// Distance from [p] to the segment [a]–[b].
double distanceToSegment(Offset p, Offset a, Offset b) {
  final ab = b - a;
  final length = ab.distanceSquared;
  if (length == 0) {
    return (p - a).distance;
  }
  final t = (((p.dx - a.dx) * ab.dx + (p.dy - a.dy) * ab.dy) / length).clamp(
    0.0,
    1.0,
  );
  return (p - (a + ab * t)).distance;
}

/// Color `#rrggbb` as an ARGB value.
int parseBoardColor(String value) {
  final match = RegExp(r'^#([0-9a-fA-F]{6})$').firstMatch(value);
  if (match == null) {
    throw ApiFormatException.shape('BoardColor');
  }
  return 0xFF000000 | int.parse(match.group(1)!, radix: 16);
}

Offset _pointOf(Object? json) => switch (json) {
  [num x, num y] || [num x, num y, num _] => Offset(x.toDouble(), y.toDouble()),
  _ => throw ApiFormatException.shape('BoardPoint'),
};

/// Freehand stroke; [points] are relative to [origin].
final class BoardStroke extends BoardElementData {
  const BoardStroke({
    required this.origin,
    required this.points,
    required this.color,
    required this.size,
  });

  final Offset origin;
  final List<Offset> points;
  final int color;
  final double size;

  @override
  Rect get bounds {
    var rect = Rect.fromCenter(
      center: origin + points.first,
      width: 0,
      height: 0,
    );
    for (final point in points) {
      rect = rect.expandToInclude(
        Rect.fromCenter(center: origin + point, width: 0, height: 0),
      );
    }
    return rect.inflate(size / 2);
  }

  @override
  Offset get anchor => origin;

  @override
  BoardStroke moved(Offset delta) => BoardStroke(
    origin: origin + delta,
    points: points,
    color: color,
    size: size,
  );

  @override
  bool hits(Offset point, double tolerance) {
    final reach = size / 2 + tolerance;
    if (points.length == 1) {
      return (origin + points.first - point).distance <= reach;
    }
    for (var i = 1; i < points.length; i++) {
      if (distanceToSegment(
            point,
            origin + points[i - 1],
            origin + points[i],
          ) <=
          reach) {
        return true;
      }
    }
    return false;
  }

  @override
  Map<String, Object?> toJson() => {
    'kind': 'stroke',
    'x': _round(origin.dx),
    'y': _round(origin.dy),
    'points': [
      for (final point in points) [_round(point.dx), _round(point.dy)],
    ],
    'color': boardColorWire(color),
    'size': size,
  };
}

enum BoardShapeKind {
  rect('rect'),
  ellipse('ellipse'),
  line('line'),
  arrow('arrow');

  const BoardShapeKind(this.wire);

  final String wire;

  static BoardShapeKind fromWire(String value) =>
      enumFromWire(values, value, 'BoardShape', (kind) => kind.wire);
}

/// Rectangle, ellipse (fill `w`×`h`) or line/arrow from (`x`,`y`) to (`x+w`,`y+h`).
final class BoardShape extends BoardElementData {
  const BoardShape({
    required this.shape,
    required this.x,
    required this.y,
    required this.w,
    required this.h,
    required this.color,
    required this.fill,
    required this.size,
  });

  final BoardShapeKind shape;
  final double x;
  final double y;
  final double w;
  final double h;
  final int color;
  final int? fill;
  final double size;

  @override
  Rect get bounds =>
      Rect.fromPoints(Offset(x, y), Offset(x + w, y + h)).inflate(size);

  @override
  Offset get anchor => Offset(x, y);

  @override
  BoardShape moved(Offset delta) => BoardShape(
    shape: shape,
    x: x + delta.dx,
    y: y + delta.dy,
    w: w,
    h: h,
    color: color,
    fill: fill,
    size: size,
  );

  @override
  bool hits(Offset point, double tolerance) => switch (shape) {
    BoardShapeKind.line || BoardShapeKind.arrow =>
      distanceToSegment(point, Offset(x, y), Offset(x + w, y + h)) <=
          size / 2 + tolerance,
    _ => super.hits(point, tolerance),
  };

  @override
  Map<String, Object?> toJson() => {
    'kind': 'shape',
    'shape': shape.wire,
    'x': _round(x),
    'y': _round(y),
    'w': _round(w),
    'h': _round(h),
    'color': boardColorWire(color),
    'fill': fill == null ? null : boardColorWire(fill!),
    'size': size,
  };
}

/// Free text; [width] = wrap width, `null` = as wide as the text.
final class BoardText extends BoardElementData {
  const BoardText({
    required this.x,
    required this.y,
    required this.width,
    required this.text,
    required this.fontSize,
    required this.color,
  });

  final double x;
  final double y;
  final double? width;
  final String text;
  final double fontSize;
  final int color;

  @override
  Rect get bounds {
    // Rough estimate; good enough to fit the view.
    final lines = text.split('\n');
    final longest = lines.fold<int>(
      0,
      (max, line) => line.length > max ? line.length : max,
    );
    final w = width ?? math.max(1, longest) * fontSize * 0.6;
    return Rect.fromLTWH(x, y, w, lines.length * fontSize * 1.3);
  }

  @override
  Offset get anchor => Offset(x, y);

  @override
  BoardText moved(Offset delta) => BoardText(
    x: x + delta.dx,
    y: y + delta.dy,
    width: width,
    text: text,
    fontSize: fontSize,
    color: color,
  );

  @override
  Map<String, Object?> toJson() => {
    'kind': 'text',
    'x': _round(x),
    'y': _round(y),
    'w': width,
    'text': text,
    'fontSize': fontSize,
    'color': boardColorWire(color),
  };
}

/// Sticky note.
final class BoardNote extends BoardElementData {
  const BoardNote({
    required this.rect,
    required this.text,
    required this.color,
  });

  final Rect rect;
  final String text;
  final int color;

  @override
  Rect get bounds => rect;

  @override
  Offset get anchor => rect.topLeft;

  @override
  BoardNote moved(Offset delta) =>
      BoardNote(rect: rect.shift(delta), text: text, color: color);

  @override
  Map<String, Object?> toJson() => {
    'kind': 'note',
    'x': _round(rect.left),
    'y': _round(rect.top),
    'w': _round(rect.width),
    'h': _round(rect.height),
    'text': text,
    'color': boardColorWire(color),
  };
}

/// Image from Files.
final class BoardImage extends BoardElementData {
  const BoardImage({
    required this.rect,
    required this.fileId,
    required this.path,
  });

  final Rect rect;
  final String fileId;
  final String? path;

  @override
  Rect get bounds => rect;

  @override
  Offset get anchor => rect.topLeft;

  @override
  BoardImage moved(Offset delta) =>
      BoardImage(rect: rect.shift(delta), fileId: fileId, path: path);

  @override
  Map<String, Object?> toJson() => {
    'kind': 'image',
    'x': _round(rect.left),
    'y': _round(rect.top),
    'w': _round(rect.width),
    'h': _round(rect.height),
    'fileId': fileId,
    'path': path,
  };
}

/// Card of a knowledge entry (stage 3). The server fills in [title] and [entryKind] from the entry when the card is
/// placed; the entry itself is the source of truth. The app moves such cards but does not create them.
final class BoardKnowledge extends BoardElementData {
  const BoardKnowledge({
    required this.rect,
    required this.entryId,
    required this.entryKind,
    required this.title,
  });

  final Rect rect;
  final String entryId;
  final KnowledgeKind entryKind;
  final String title;

  @override
  Rect get bounds => rect;

  @override
  Offset get anchor => rect.topLeft;

  @override
  BoardKnowledge moved(Offset delta) => BoardKnowledge(
    rect: rect.shift(delta),
    entryId: entryId,
    entryKind: entryKind,
    title: title,
  );

  @override
  Map<String, Object?> toJson() => {
    'kind': 'knowledge',
    'x': _round(rect.left),
    'y': _round(rect.top),
    'w': _round(rect.width),
    'h': _round(rect.height),
    'entryId': entryId,
    'entryKind': entryKind.wire,
    'title': title,
  };
}

/// Comment pin with replies.
final class BoardComment extends BoardElementData {
  const BoardComment({
    required this.position,
    required this.text,
    required this.resolved,
    required this.replies,
  });

  final Offset position;
  final String text;
  final bool resolved;
  final List<BoardReply> replies;

  @override
  Rect get bounds => Rect.fromLTWH(position.dx, position.dy - 28, 28, 28);

  @override
  Offset get anchor => position;

  @override
  BoardComment moved(Offset delta) => BoardComment(
    position: position + delta,
    text: text,
    resolved: resolved,
    replies: replies,
  );

  /// Replies are added with a `reply` operation, never sent with the element.
  @override
  Map<String, Object?> toJson() => {
    'kind': 'comment',
    'x': _round(position.dx),
    'y': _round(position.dy),
    'text': text,
    'resolved': resolved,
  };
}

/// Reply to a comment.
class BoardReply {
  const BoardReply({
    required this.author,
    required this.text,
    required this.createdAt,
  });

  factory BoardReply.fromJson(Object? json) => switch (json) {
    {
      'author': Object? author,
      'text': String text,
      'createdAt': String createdAt,
    }
        when isIsoTimestamp(createdAt) =>
      BoardReply(
        author: FileAuthor.fromJson(author),
        text: text,
        createdAt: parseIsoTimestamp(createdAt),
      ),
    _ => throw ApiFormatException.shape('BoardReply'),
  };

  final FileAuthor author;
  final String text;
  final DateTime createdAt;
}

/// An element of the board with its order (`z`, larger = further up).
class BoardElement {
  const BoardElement({
    required this.id,
    required this.z,
    required this.data,
    required this.createdBy,
    required this.updatedAt,
  });

  factory BoardElement.fromJson(Object? json) => switch (json) {
    {
      'id': String id,
      'z': int z,
      'data': Object? data,
      'createdBy': Object? createdBy,
      'updatedAt': String updatedAt,
    }
        when isUuid(id) && isIsoTimestamp(updatedAt) =>
      BoardElement(
        id: id,
        z: z,
        data: BoardElementData.fromJson(data),
        createdBy: FileAuthor.fromJson(createdBy),
        updatedAt: parseIsoTimestamp(updatedAt),
      ),
    _ => throw ApiFormatException.shape('BoardElement'),
  };

  final String id;
  final int z;
  final BoardElementData data;
  final FileAuthor createdBy;
  final DateTime updatedAt;
}

/// Reads the elements of a list; elements of a kind this app does not know yet are skipped instead of failing the board.
List<BoardElement> _elementsOf(List<Object?> list) {
  final elements = <BoardElement>[];
  for (final json in list) {
    try {
      elements.add(BoardElement.fromJson(json));
    } on ApiFormatException {
      continue;
    }
  }
  return elements;
}

/// The whole board (`BoardResponse`). `version` = sequence number of the last change.
class BoardSnapshot {
  const BoardSnapshot({required this.version, required this.elements});

  factory BoardSnapshot.fromJson(Object? json) => switch (json) {
    {'version': int version, 'elements': List<Object?> elements}
        when version >= 0 =>
      BoardSnapshot(version: version, elements: _elementsOf(elements)),
    _ => throw ApiFormatException.shape('BoardResponse'),
  };

  final int version;
  final List<BoardElement> elements;

  /// The board after [changes]: changed elements replaced, deleted ones removed.
  BoardSnapshot apply(BoardChanges changes) {
    final byId = <String, BoardElement>{
      for (final element in elements) element.id: element,
    };
    for (final id in changes.deleted) {
      byId.remove(id);
    }
    for (final element in changes.elements) {
      byId[element.id] = element;
    }
    return BoardSnapshot(
      version: changes.version,
      elements: byId.values.toList(),
    );
  }

  /// Elements in drawing order (bottom first).
  List<BoardElement> get ordered =>
      [...elements]..sort((a, b) => a.z.compareTo(b.z));

  /// Area of all elements; `null` for an empty board.
  Rect? get bounds {
    Rect? rect;
    for (final element in elements) {
      final box = element.data.bounds;
      rect = rect == null ? box : rect.expandToInclude(box);
    }
    return rect;
  }
}

/// A board in the project's list (`BoardSummary`).
class BoardSummary {
  const BoardSummary({
    required this.id,
    required this.name,
    required this.elementCount,
  });

  factory BoardSummary.fromJson(Object? json) => switch (json) {
    {'id': String id, 'name': String name, 'elementCount': int elementCount}
        when isUuid(id) =>
      BoardSummary(id: id, name: name, elementCount: elementCount),
    _ => throw ApiFormatException.shape('BoardSummary'),
  };

  final String id;
  final String name;
  final int elementCount;
}

/// The boards of a project, oldest first (`BoardListResponse`).
List<BoardSummary> boardListFromJson(Object? json) => switch (json) {
  {'boards': List<Object?> boards} =>
    boards.map(BoardSummary.fromJson).toList(),
  _ => throw ApiFormatException.shape('BoardListResponse'),
};

/// Most operations per request (`BOARD_OPS_MAX`).
const int boardOpsMax = 200;

/// Most points of a stroke (`BOARD_STROKE_POINTS_MAX`).
const int boardStrokePointsMax = 4000;

/// An operation on a board (`BoardOp`); several go together in one request (`POST .../boards/:id/ops`).
sealed class BoardOp {
  const BoardOp();

  Map<String, Object?> toJson();
}

/// New element; [id] is assigned by the client so that the app can undo it.
final class BoardCreateOp extends BoardOp {
  const BoardCreateOp(this.id, this.element);

  final String id;
  final BoardElementData element;

  @override
  Map<String, Object?> toJson() => {
    'op': 'create',
    'id': id,
    'element': element.toJson(),
  };
}

/// Changes only the given fields (`BoardPatch`), e.g. `{'x': 10, 'y': 20}` or `{'text': '…'}`.
final class BoardUpdateOp extends BoardOp {
  const BoardUpdateOp(this.id, this.patch);

  final String id;
  final Map<String, Object?> patch;

  @override
  Map<String, Object?> toJson() => {'op': 'update', 'id': id, 'patch': patch};
}

final class BoardDeleteOp extends BoardOp {
  const BoardDeleteOp(this.id);

  final String id;

  @override
  Map<String, Object?> toJson() => {'op': 'delete', 'id': id};
}

/// Reply to a comment.
final class BoardReplyOp extends BoardOp {
  const BoardReplyOp(this.id, this.text);

  final String id;
  final String text;

  @override
  Map<String, Object?> toJson() => {'op': 'reply', 'id': id, 'text': text};
}

/// Patch that moves an element to [anchor] (`x`/`y`, the same for every kind).
Map<String, Object?> movePatch(Offset anchor) => {
  'x': _round(anchor.dx),
  'y': _round(anchor.dy),
};

/// A new random element ID (UUID v4), like `crypto.randomUUID()` in the web app.
String newBoardId([math.Random? random]) {
  final source = random ?? math.Random.secure();
  final bytes = List<int>.generate(16, (_) => source.nextInt(256));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  final hex = bytes.map((b) => b.toRadixString(16).padLeft(2, '0')).join();
  return '${hex.substring(0, 8)}-${hex.substring(8, 12)}-${hex.substring(12, 16)}-'
      '${hex.substring(16, 20)}-${hex.substring(20)}';
}

/// Path of a board image in Files: `board/<YYYY-MM-DD>/<short-id>-<name>` (`boardImagePath` in the protocol).
String boardImagePath(String fileName, DateTime now, String shortId) {
  final date = now.toUtc().toIso8601String().substring(0, 10);
  var cleaned = fileName
      .replaceAll(RegExp(r'[^\w.-]+'), '-')
      .replaceAll(RegExp('-+'), '-')
      .replaceAll(RegExp(r'^[-.]+|[-.]+$'), '');
  if (cleaned.length > 80) {
    cleaned = cleaned.substring(0, 80);
  }
  return 'board/$date/$shortId-${cleaned.isEmpty ? 'image' : cleaned}';
}

/// Size of an image on the board: at most 640 wide or 480 high, aspect ratio kept (`fitImage` in the web app).
Size fitBoardImage(double width, double height) {
  final scale = math.min(
    1,
    math.min(640 / math.max(width, 1), 480 / math.max(height, 1)),
  );
  return Size(
    math.max(1, (width * scale).roundToDouble()),
    math.max(1, (height * scale).roundToDouble()),
  );
}

/// Changes since a version (`BoardChangesResponse`).
class BoardChanges {
  const BoardChanges({
    required this.version,
    required this.elements,
    required this.deleted,
    required this.reset,
  });

  factory BoardChanges.fromJson(Object? json) => switch (json) {
    {
      'version': int version,
      'elements': List<Object?> elements,
      'deleted': List<Object?> deleted,
      'reset': bool reset,
    } =>
      BoardChanges(
        version: version,
        elements: _elementsOf(elements),
        deleted: deleted.whereType<String>().toList(),
        reset: reset,
      ),
    _ => throw ApiFormatException.shape('BoardChangesResponse'),
  };

  /// Result of operations (`BoardOpsResponse`): like changes, never a reset.
  factory BoardChanges.fromOpsJson(Object? json) => switch (json) {
    {
      'version': int version,
      'elements': List<Object?> elements,
      'deleted': List<Object?> deleted,
    } =>
      BoardChanges(
        version: version,
        elements: _elementsOf(elements),
        deleted: deleted.whereType<String>().toList(),
        reset: false,
      ),
    _ => throw ApiFormatException.shape('BoardOpsResponse'),
  };

  final int version;
  final List<BoardElement> elements;
  final List<String> deleted;

  /// The version is too old: reload the whole board.
  final bool reset;
}
