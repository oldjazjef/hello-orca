import 'dart:async';

import 'package:orca_mobile/src/realtime/live_connection.dart';
import 'package:web_socket_channel/io.dart';

/// Native (iOS/Android): the server needs the session cookie in the upgrade request, hence custom headers.
Future<LiveConnection> connectLive(Uri uri, Map<String, String> headers) async {
  final channel = IOWebSocketChannel.connect(
    uri,
    headers: headers,
    pingInterval: const Duration(seconds: 25),
  );
  await channel.ready;
  return _IoLiveConnection(channel);
}

final class _IoLiveConnection implements LiveConnection {
  _IoLiveConnection(this._channel);

  final IOWebSocketChannel _channel;

  @override
  Stream<Object?> get messages => _channel.stream;

  @override
  void add(String text) => _channel.sink.add(text);

  @override
  Future<void> close() => _channel.sink.close();
}
