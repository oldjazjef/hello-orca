import 'package:flutter_test/flutter_test.dart';
import 'package:orca_mobile/src/session/validators.dart';

void main() {
  test('validateInstanceAddress meldet Fehler auf Deutsch', () {
    expect(
      validateInstanceAddress(''),
      'Bitte die Adresse der Instanz eingeben.',
    );
    expect(validateInstanceAddress('orca.example.com'), isNull);
  });

  test('validateEmail prüft Form und Pflichtfeld', () {
    expect(validateEmail(null), 'Bitte eine E-Mail-Adresse eingeben.');
    expect(
      validateEmail('anna@'),
      'Bitte eine gültige E-Mail-Adresse eingeben.',
    );
    expect(validateEmail(' anna@example.org '), isNull);
  });

  test('validatePassword verlangt ein Passwort bis 200 Zeichen', () {
    expect(validatePassword(''), 'Bitte ein Passwort eingeben.');
    expect(validatePassword('x' * 200), isNull);
    expect(
      validatePassword('x' * 201),
      'Das Passwort darf höchstens 200 Zeichen lang sein.',
    );
  });

  test('Meldungen verwenden kein ß', () {
    final messages = [
      validateInstanceAddress(''),
      validateEmail(''),
      validatePassword(''),
      validatePassword('x' * 201),
    ];
    for (final message in messages) {
      expect(message, isNot(contains('ß')));
    }
  });
}
