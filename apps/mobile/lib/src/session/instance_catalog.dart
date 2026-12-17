import 'dart:convert';

import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/core/wire.dart';
import 'package:orca_mobile/src/session/instance_address.dart';
import 'package:orca_mobile/src/session/key_value_store.dart';

/// A saved instance with its session cookie (FR-MOB-02: several instances).
class SavedInstance {
  const SavedInstance({
    required this.id,
    required this.baseUrl,
    this.sessionCookie,
  });

  factory SavedInstance.fromJson(Object? json) => switch (json) {
    {'id': String id, 'url': String url, 'sessionCookie': String? sessionCookie}
        when id.isNotEmpty =>
      SavedInstance(id: id, baseUrl: _uriOf(url), sessionCookie: sessionCookie),
    _ => throw ApiFormatException.shape('SavedInstance'),
  };

  final String id;
  final Uri baseUrl;

  /// Value of the `orca_session` cookie; `null` if signed out.
  final String? sessionCookie;

  String get label => InstanceAddress(baseUrl: baseUrl).label;

  SavedInstance withSessionCookie(String? cookie) =>
      SavedInstance(id: id, baseUrl: baseUrl, sessionCookie: cookie);

  Map<String, Object?> toJson() => {
    'id': id,
    'url': baseUrl.toString(),
    'sessionCookie': sessionCookie,
  };
}

/// All saved instances and the active one.
class InstanceCatalog {
  const InstanceCatalog({required this.instances, required this.activeId});

  factory InstanceCatalog.fromJson(Object? json) => switch (json) {
    {'activeId': String? activeId, 'instances': List<Object?> instances} =>
      InstanceCatalog(
        instances: instances.map(SavedInstance.fromJson).toList(),
        activeId: activeId,
      ),
    _ => throw ApiFormatException.shape('InstanceCatalog'),
  };

  static const InstanceCatalog empty = InstanceCatalog(
    instances: <SavedInstance>[],
    activeId: null,
  );

  final List<SavedInstance> instances;
  final String? activeId;

  SavedInstance? get active {
    for (final instance in instances) {
      if (instance.id == activeId) {
        return instance;
      }
    }
    return null;
  }

  SavedInstance? byId(String id) {
    for (final instance in instances) {
      if (instance.id == id) {
        return instance;
      }
    }
    return null;
  }

  SavedInstance? byBaseUrl(Uri baseUrl) {
    for (final instance in instances) {
      if (instance.baseUrl == baseUrl) {
        return instance;
      }
    }
    return null;
  }

  InstanceCatalog replaceInstance(SavedInstance updated) => InstanceCatalog(
    instances: [
      for (final instance in instances)
        if (instance.id == updated.id) updated else instance,
    ],
    activeId: activeId,
  );

  InstanceCatalog withInstance(SavedInstance added, {required bool activate}) =>
      InstanceCatalog(
        instances: [...instances, added],
        activeId: activate ? added.id : activeId,
      );

  InstanceCatalog activate(String? id) =>
      InstanceCatalog(instances: instances, activeId: id);

  Map<String, Object?> toJson() => {
    'activeId': activeId,
    'instances': [for (final instance in instances) instance.toJson()],
  };
}

/// Stores the catalog encrypted (a single key so that changes apply atomically).
class InstanceRepository {
  const InstanceRepository(this._store);

  static const String storageKey = 'orca.instances.v1';

  final KeyValueStore _store;

  /// Loads the catalog. An unreadable entry is treated like an empty catalog.
  Future<InstanceCatalog> load() async {
    final raw = await _store.read(storageKey);
    if (raw == null) {
      return InstanceCatalog.empty;
    }
    try {
      return InstanceCatalog.fromJson(decodeJsonText(raw));
    } on OrcaException {
      return InstanceCatalog.empty;
    }
  }

  Future<void> save(InstanceCatalog catalog) =>
      _store.write(storageKey, jsonEncode(catalog.toJson()));
}

Uri _uriOf(String value) {
  final uri = Uri.tryParse(value);
  if (uri == null || !uri.hasAuthority) {
    throw ApiFormatException.shape('SavedInstance.url');
  }
  return uri;
}
