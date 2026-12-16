import 'dart:convert';

import 'package:http/http.dart' as http;
import 'package:orca_mobile/src/session/key_value_store.dart';

/// Version of this build (`--dart-define=ORCA_APP_VERSION=1.2.3`, set by the release workflow); empty in development.
const String buildAppVersion = String.fromEnvironment('ORCA_APP_VERSION');

/// How this build is distributed: `apk` (file from the GitHub release) or `play` (Google Play, which updates the app
/// itself). Set by the release workflow (`--dart-define=ORCA_DISTRIBUTION=…`).
const String buildDistribution = String.fromEnvironment(
  'ORCA_DISTRIBUTION',
  defaultValue: 'apk',
);

/// Repository whose releases contain the APK.
const String updateRepository = 'oldjazjef/hello-orca';

/// A newer release with the download of its APK.
typedef AppUpdate = ({String version, Uri downloadUrl});

/// A release version `X.Y.Z`.
typedef ReleaseVersion = ({int major, int minor, int patch});

final RegExp _versionPattern = RegExp(r'^v?(\d{1,9})\.(\d{1,9})\.(\d{1,9})$');

ReleaseVersion? parseVersion(String value) {
  final match = _versionPattern.firstMatch(value.trim());
  if (match == null) {
    return null;
  }
  return (
    major: int.parse(match.group(1)!),
    minor: int.parse(match.group(2)!),
    patch: int.parse(match.group(3)!),
  );
}

/// `latest` is a newer release version than `current`.
bool isNewerVersion(String latest, String current) {
  final a = parseVersion(latest);
  final b = parseVersion(current);
  if (a == null || b == null) {
    return false;
  }
  final diff = a.major != b.major
      ? a.major - b.major
      : a.minor != b.minor
      ? a.minor - b.minor
      : a.patch - b.patch;
  return diff > 0;
}

/// The latest release from `GET /repos/{owner}/{repo}/releases/latest`: version and the download of
/// `Orca-<version>.apk` (otherwise the release page). `null` for drafts, pre-releases and unexpected answers.
AppUpdate? latestReleaseFrom(Object? body) {
  if (body is! Map<String, Object?>) {
    return null;
  }
  final tag = body['tag_name'];
  final page = body['html_url'];
  if (tag is! String ||
      page is! String ||
      body['draft'] == true ||
      body['prerelease'] == true) {
    return null;
  }
  final version = parseVersion(tag);
  final pageUrl = Uri.tryParse(page);
  if (version == null || pageUrl == null) {
    return null;
  }
  final name = '${version.major}.${version.minor}.${version.patch}';
  var download = pageUrl;
  final assets = body['assets'];
  if (assets is List<Object?>) {
    for (final asset in assets) {
      if (asset is Map<String, Object?> &&
          asset['name'] == 'Orca-$name.apk' &&
          asset['browser_download_url'] is String) {
        download =
            Uri.tryParse(asset['browser_download_url']! as String) ?? pageUrl;
      }
    }
  }
  return (version: name, downloadUrl: download);
}

/// Update notice for the APK from the GitHub release: asks the public releases API once per app start (no telemetry)
/// and remembers which version the user dismissed. Builds from Google Play, development builds and other platforms
/// get no notice: Play installs updates itself.
class AppUpdateChecker {
  AppUpdateChecker({
    required this.httpClient,
    required this.store,
    this.currentVersion = buildAppVersion,
    this.distribution = buildDistribution,
    this.enabled = true,
  });

  static const String dismissedKey = 'update.dismissedVersion';

  final http.Client httpClient;
  final KeyValueStore store;
  final String currentVersion;
  final String distribution;

  /// `false` on platforms without an APK (iOS, web).
  final bool enabled;

  Future<AppUpdate?>? _result;

  /// The newer release, if there is one that the user has not dismissed. Asks GitHub at most once per app start.
  Future<AppUpdate?> check() => _result ??= _check();

  Future<AppUpdate?> _check() async {
    if (!enabled ||
        distribution != 'apk' ||
        parseVersion(currentVersion) == null) {
      return null;
    }
    try {
      final response = await httpClient
          .get(
            Uri.https(
              'api.github.com',
              '/repos/$updateRepository/releases/latest',
            ),
            headers: const {'accept': 'application/vnd.github+json'},
          )
          .timeout(const Duration(seconds: 15));
      if (response.statusCode != 200) {
        return null;
      }
      final latest = latestReleaseFrom(jsonDecode(response.body));
      if (latest == null || !isNewerVersion(latest.version, currentVersion)) {
        return null;
      }
      if (await store.read(dismissedKey) == latest.version) {
        return null;
      }
      return latest;
    } on Object {
      // No network or an unexpected answer: no notice, the next app start tries again.
      return null;
    }
  }

  /// "Later": no notice for this version any more (a newer one is shown again).
  Future<void> dismiss(String version) => store.write(dismissedKey, version);
}
