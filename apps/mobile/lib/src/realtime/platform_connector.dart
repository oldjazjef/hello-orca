import 'package:orca_mobile/src/realtime/live_connection.dart';
import 'package:orca_mobile/src/realtime/live_connection_web.dart'
    if (dart.library.io) 'package:orca_mobile/src/realtime/live_connection_io.dart'
    as platform;

/// Standard-Verbindung der jeweiligen Plattform (nativ mit Cookie- und Origin-Header).
Future<LiveConnection> connectLive(Uri uri, Map<String, String> headers) =>
    platform.connectLive(uri, headers);
