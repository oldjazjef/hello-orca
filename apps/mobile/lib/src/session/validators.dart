import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/session/instance_address.dart';

/// Text of an [InstanceAddressException] in the active language.
String instanceAddressErrorText(
  AppLocalizations l10n,
  InstanceAddressError error,
) => switch (error) {
  InstanceAddressError.empty => l10n.errorEnterAddress,
  InstanceAddressError.invalid => l10n.errorInvalidAddress,
  InstanceAddressError.forbiddenParts => l10n.errorAddressParts,
  InstanceAddressError.missingToken => l10n.errorInviteNoToken,
};

/// Form validators with localized messages. `null` means valid.
String? validateInstanceAddress(AppLocalizations l10n, String? value) {
  try {
    InstanceAddress.parse(value ?? '');
    return null;
  } on InstanceAddressException catch (error) {
    return instanceAddressErrorText(l10n, error.error);
  }
}

/// Email address (simple check; the final check is done by the server).
String? validateEmail(AppLocalizations l10n, String? value) {
  final trimmed = (value ?? '').trim();
  if (trimmed.isEmpty) {
    return l10n.errorEnterEmail;
  }
  if (!_emailPattern.hasMatch(trimmed)) {
    return l10n.errorInvalidEmail;
  }
  return null;
}

/// Password when signing in: not empty, at most 200 characters (`PASSWORD_MAX_LENGTH`).
String? validatePassword(AppLocalizations l10n, String? value) {
  final password = value ?? '';
  if (password.isEmpty) {
    return l10n.errorEnterPassword;
  }
  if (password.length > _passwordMaxLength) {
    return l10n.errorPasswordTooLong(_passwordMaxLength);
  }
  return null;
}

const int _passwordMaxLength = 200;

final RegExp _emailPattern = RegExp(r'^[^\s@]+@[^\s@]+\.[^\s@]+$');
