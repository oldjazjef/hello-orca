/// Eine offene WebSocket-Verbindung, unabhängig von der Plattform (in Tests durch eine Fake-Verbindung ersetzbar).
abstract interface class LiveConnection {
  /// Eingehende Textnachrichten.
  Stream<Object?> get messages;

  /// Sendet eine Textnachricht.
  void add(String text);

  /// Schliesst die Verbindung.
  Future<void> close();
}

/// Baut eine Verbindung auf und wirft, wenn der Aufbau fehlschlägt. Die Header (`Cookie`, `Origin`) gelten nur nativ.
typedef LiveConnector = Future<LiveConnection> Function(
  Uri uri,
  Map<String, String> headers,
);
