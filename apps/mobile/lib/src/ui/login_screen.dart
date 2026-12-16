import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/session/app_state.dart';
import 'package:orca_mobile/src/session/instance_address.dart';
import 'package:orca_mobile/src/session/validators.dart';
import 'package:orca_mobile/src/ui/error_text.dart';
import 'package:orca_mobile/src/ui/instance_sheet.dart';
import 'package:orca_mobile/src/ui/language_sheet.dart';
import 'package:orca_mobile/src/ui/theme.dart';
import 'package:orca_mobile/src/ui/widgets.dart';

/// First start and sign-in (FR-MOB-02): instance address, then email and password.
class LoginScreen extends StatefulWidget {
  const LoginScreen({required this.state, super.key});

  final AppState state;

  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  final GlobalKey<FormState> _formKey = GlobalKey<FormState>();
  late final TextEditingController _address = TextEditingController(
    text: widget.state.activeInstance?.baseUrl.toString() ?? '',
  );
  final TextEditingController _email = TextEditingController();
  final TextEditingController _password = TextEditingController();
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _address.dispose();
    _email.dispose();
    _password.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    // The review login of the app stores starts the demo mode, whatever server address is entered.
    if (widget.state.isReviewLogin(
      email: _email.text,
      password: _password.text,
    )) {
      setState(() => _error = null);
      await widget.state.signInDemo();
      return;
    }
    if (!(_formKey.currentState?.validate() ?? false)) {
      return;
    }
    final InstanceAddress address;
    try {
      address = InstanceAddress.parse(_address.text);
    } on InstanceAddressException catch (exception) {
      setState(
        () => _error = instanceAddressErrorText(
          AppLocalizations.of(context),
          exception.error,
        ),
      );
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await widget.state.signIn(
        address: address,
        email: _email.text.trim(),
        password: _password.text,
      );
    } on OrcaException catch (exception) {
      if (mounted) {
        setState(
          () => _error = localizedErrorText(
            AppLocalizations.of(context),
            exception,
          ),
        );
      }
    } finally {
      if (mounted) {
        setState(() => _busy = false);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final hasToken = _invitePresent(_address.text);
    final colors = OrcaColors.of(context);
    final textTheme = Theme.of(context).textTheme;
    return Scaffold(
      body: SafeArea(
        child: Stack(
          children: [
            Center(
              child: SingleChildScrollView(
                padding: const EdgeInsets.all(24),
                child: ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 420),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      const Center(child: OrcaLogo(size: 64)),
                      const SizedBox(height: 16),
                      Text(
                        l10n.loginTitle,
                        textAlign: TextAlign.center,
                        style: textTheme.headlineSmall?.copyWith(
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                      const SizedBox(height: 6),
                      Text(
                        l10n.loginSubtitle,
                        textAlign: TextAlign.center,
                        style: textTheme.bodyMedium?.copyWith(
                          color: colors.mutedForeground,
                        ),
                      ),
                      const SizedBox(height: 24),
                      OrcaCard(
                        padding: const EdgeInsets.all(20),
                        child: Form(
                          key: _formKey,
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.stretch,
                            children: [
                              _Label(l10n.serverAddressLabel),
                              TextFormField(
                                key: const Key('address'),
                                controller: _address,
                                keyboardType: TextInputType.url,
                                autocorrect: false,
                                decoration: InputDecoration(
                                  hintText: l10n.serverAddressHint,
                                ),
                                validator: (value) =>
                                    validateInstanceAddress(l10n, value),
                                onChanged: (_) => setState(() {}),
                              ),
                              if (hasToken) ...[
                                const SizedBox(height: 8),
                                Text(
                                  l10n.inviteLinkDetected,
                                  style: textTheme.bodySmall?.copyWith(
                                    color: colors.info.foreground,
                                  ),
                                ),
                              ],
                              const SizedBox(height: 16),
                              _Label(l10n.emailLabel),
                              TextFormField(
                                key: const Key('email'),
                                controller: _email,
                                keyboardType: TextInputType.emailAddress,
                                autocorrect: false,
                                autofillHints: const [AutofillHints.email],
                                validator: (value) =>
                                    validateEmail(l10n, value),
                              ),
                              const SizedBox(height: 16),
                              _Label(l10n.passwordLabel),
                              TextFormField(
                                key: const Key('password'),
                                controller: _password,
                                obscureText: true,
                                autofillHints: const [AutofillHints.password],
                                validator: (value) =>
                                    validatePassword(l10n, value),
                                onFieldSubmitted: (_) => _submit(),
                              ),
                              if (_error != null) ...[
                                const SizedBox(height: 16),
                                Text(
                                  _error!,
                                  style: TextStyle(color: colors.destructive),
                                ),
                              ],
                              const SizedBox(height: 20),
                              FilledButton(
                                onPressed: _busy ? null : _submit,
                                child: _busy
                                    ? SizedBox(
                                        height: 20,
                                        width: 20,
                                        child: CircularProgressIndicator(
                                          strokeWidth: 2,
                                          color: colors.primaryForeground,
                                        ),
                                      )
                                    : Text(l10n.signIn),
                              ),
                            ],
                          ),
                        ),
                      ),
                      if (widget.state.instances.isNotEmpty) ...[
                        const SizedBox(height: 12),
                        TextButton(
                          onPressed: () =>
                              showInstanceSheet(context, widget.state),
                          child: Text(l10n.chooseSavedServer),
                        ),
                      ],
                    ],
                  ),
                ),
              ),
            ),
            Positioned(
              top: 4,
              right: 8,
              child: IconButton(
                key: const Key('language-button'),
                tooltip: l10n.language,
                icon: const Icon(Icons.translate),
                onPressed: () => showLanguageSheet(context, widget.state),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _Label extends StatelessWidget {
  const _Label(this.text);

  final String text;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(bottom: 6),
    child: Text(
      text,
      style: Theme.of(context).textTheme.labelLarge
          ?.copyWith(fontWeight: FontWeight.w600),
    ),
  );
}

bool _invitePresent(String text) {
  try {
    return InstanceAddress.parse(text).inviteToken != null;
  } on InstanceAddressException {
    return false;
  }
}
