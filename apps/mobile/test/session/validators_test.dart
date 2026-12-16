import 'package:flutter_test/flutter_test.dart';
import 'package:orca_mobile/l10n/app_localizations_de.dart';
import 'package:orca_mobile/l10n/app_localizations_en.dart';
import 'package:orca_mobile/src/session/validators.dart';

void main() {
  final en = AppLocalizationsEn();
  final de = AppLocalizationsDe();

  test('validateInstanceAddress reports errors in the active language', () {
    expect(validateInstanceAddress(en, ''), 'Please enter the server address.');
    expect(
      validateInstanceAddress(de, ''),
      'Bitte die Adresse der Instanz eingeben.',
    );
    expect(validateInstanceAddress(en, 'orca.example.com'), isNull);
  });

  test('validateEmail checks format and required field', () {
    expect(validateEmail(en, null), 'Please enter an email address.');
    expect(validateEmail(en, 'anna@'), 'Please enter a valid email address.');
    expect(
      validateEmail(de, 'anna@'),
      'Bitte eine gültige E-Mail-Adresse eingeben.',
    );
    expect(validateEmail(en, ' anna@example.org '), isNull);
  });

  test('validatePassword requires a password of at most 200 characters', () {
    expect(validatePassword(en, ''), 'Please enter a password.');
    expect(validatePassword(en, 'x' * 200), isNull);
    expect(
      validatePassword(en, 'x' * 201),
      'The password must be at most 200 characters long.',
    );
    expect(
      validatePassword(de, 'x' * 201),
      'Das Passwort darf höchstens 200 Zeichen lang sein.',
    );
  });
}
