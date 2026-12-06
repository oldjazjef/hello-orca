import 'package:orca_mobile/src/session/instance_address.dart';

/// Formularprüfungen mit deutschen Meldungen. `null` heisst gültig.
String? validateInstanceAddress(String? value) {
  try {
    InstanceAddress.parse(value ?? '');
    return null;
  } on FormatException catch (error) {
    return error.message;
  }
}

/// E-Mail-Adresse (einfache Prüfung; die endgültige Prüfung macht der Server).
String? validateEmail(String? value) {
  final trimmed = (value ?? '').trim();
  if (trimmed.isEmpty) {
    return 'Bitte eine E-Mail-Adresse eingeben.';
  }
  if (!_emailPattern.hasMatch(trimmed)) {
    return 'Bitte eine gültige E-Mail-Adresse eingeben.';
  }
  return null;
}

/// Passwort bei der Anmeldung: nicht leer, höchstens 200 Zeichen (`PASSWORD_MAX_LENGTH`).
String? validatePassword(String? value) {
  final password = value ?? '';
  if (password.isEmpty) {
    return 'Bitte ein Passwort eingeben.';
  }
  if (password.length > _passwordMaxLength) {
    return 'Das Passwort darf höchstens $_passwordMaxLength Zeichen lang sein.';
  }
  return null;
}

const int _passwordMaxLength = 200;

final RegExp _emailPattern = RegExp(r'^[^\s@]+@[^\s@]+\.[^\s@]+$');
