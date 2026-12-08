import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/session/app_state.dart';
import 'package:orca_mobile/src/session/instance_address.dart';
import 'package:orca_mobile/src/session/validators.dart';
import 'package:orca_mobile/src/ui/instance_sheet.dart';
import 'package:orca_mobile/src/ui/theme.dart';
import 'package:orca_mobile/src/ui/widgets.dart';

/// Erster Start und Anmeldung (FR-MOB-02): Adresse der Instanz, dann E-Mail und Passwort.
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
    if (!(_formKey.currentState?.validate() ?? false)) {
      return;
    }
    final InstanceAddress address;
    try {
      address = InstanceAddress.parse(_address.text);
    } on FormatException catch (exception) {
      setState(() => _error = exception.message);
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
        setState(() => _error = exception.message);
      }
    } finally {
      if (mounted) {
        setState(() => _busy = false);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final hasToken = _invitePresent(_address.text);
    final colors = OrcaColors.of(context);
    final textTheme = Theme.of(context).textTheme;
    return Scaffold(
      body: SafeArea(
        child: Center(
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
                    'Bei hello-orca anmelden',
                    textAlign: TextAlign.center,
                    style: textTheme.headlineSmall?.copyWith(
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                  const SizedBox(height: 6),
                  Text(
                    'Adresse deines hello-orca-Servers und dein Konto',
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
                          _Label('Server-Adresse'),
                          TextFormField(
                            key: const Key('address'),
                            controller: _address,
                            keyboardType: TextInputType.url,
                            autocorrect: false,
                            decoration: const InputDecoration(
                              hintText: 'orca.example.com oder Einladungslink',
                            ),
                            validator: validateInstanceAddress,
                            onChanged: (_) => setState(() {}),
                          ),
                          if (hasToken) ...[
                            const SizedBox(height: 8),
                            Text(
                              'Einladungslink erkannt. Melde dich an oder lege dein Konto in der Webapp an, '
                              'die Einladung wird dort angenommen.',
                              style: textTheme.bodySmall?.copyWith(
                                color: colors.info.foreground,
                              ),
                            ),
                          ],
                          const SizedBox(height: 16),
                          _Label('E-Mail'),
                          TextFormField(
                            key: const Key('email'),
                            controller: _email,
                            keyboardType: TextInputType.emailAddress,
                            autocorrect: false,
                            autofillHints: const [AutofillHints.email],
                            validator: validateEmail,
                          ),
                          const SizedBox(height: 16),
                          _Label('Passwort'),
                          TextFormField(
                            key: const Key('password'),
                            controller: _password,
                            obscureText: true,
                            autofillHints: const [AutofillHints.password],
                            validator: validatePassword,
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
                                : const Text('Anmelden'),
                          ),
                        ],
                      ),
                    ),
                  ),
                  if (widget.state.instances.isNotEmpty) ...[
                    const SizedBox(height: 12),
                    TextButton(
                      onPressed: () => showInstanceSheet(context, widget.state),
                      child: const Text('Gespeicherten Server wählen'),
                    ),
                  ],
                ],
              ),
            ),
          ),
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
  } on FormatException {
    return false;
  }
}
