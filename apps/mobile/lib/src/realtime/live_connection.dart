/// An open WebSocket connection, independent of the platform (replaceable by a fake connection in tests).
abstract interface class LiveConnection {
  /// Incoming text messages.
  Stream<Object?> get messages;

  /// Sends a text message.
  void add(String text);

  /// Closes the connection.
  Future<void> close();
}

/// Opens a connection and throws if it fails. The headers (`Cookie`, `Origin`) apply only natively.
typedef LiveConnector = Future<LiveConnection> Function(
  Uri uri,
  Map<String, String> headers,
);
