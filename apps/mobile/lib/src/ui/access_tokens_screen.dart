import 'dart:async';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/api/models/access_tokens.dart';
import 'package:orca_mobile/src/api/orca_api_client.dart';
import 'package:orca_mobile/src/ui/settings/settings_widgets.dart';
import 'package:orca_mobile/src/ui/theme.dart';
import 'package:orca_mobile/src/ui/widgets.dart';

String _scopeLabel(AppLocalizations l10n, AccessTokenScope scope) =>
    switch (scope) {
      AccessTokenScope.read => l10n.accessTokenScopeRead,
      AccessTokenScope.propose => l10n.accessTokenScopePropose,
    };

/// The person's access tokens for the external MCP endpoint: list, create (shown once) and revoke.
class AccessTokensScreen extends StatefulWidget {
  const AccessTokensScreen({required this.api, super.key});

  final OrcaApiClient api;

  @override
  State<AccessTokensScreen> createState() => _AccessTokensScreenState();
}

class _AccessTokensScreenState extends State<AccessTokensScreen> {
  int _revision = 0;
  bool _busy = false;

  Future<void> _create(AccessTokenList list) async {
    await Navigator.of(context).push<void>(
      MaterialPageRoute(
        builder: (_) => CreateAccessTokenScreen(api: widget.api, list: list),
      ),
    );
    if (mounted) {
      setState(() => _revision++);
    }
  }

  Future<void> _revoke(AccessToken token) async {
    final l10n = AppLocalizations.of(context);
    final confirmed = await confirmAction(
      context,
      text: l10n.accessTokenRevokeConfirm(token.name),
      confirmLabel: l10n.accessTokenRevoke,
    );
    if (!confirmed || !mounted) {
      return;
    }
    await runBusy(
      this,
      (busy) => setState(() => _busy = busy),
      () => widget.api.revokeAccessToken(token.id),
      failure: l10n.accessTokenRevokeFailed,
    );
    if (mounted) {
      setState(() => _revision++);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    return Scaffold(
      appBar: AppBar(title: Text(l10n.accessTokens)),
      body: LoadedView<AccessTokenList>(
        key: ValueKey(_revision),
        load: widget.api.listAccessTokens,
        builder: (context, list, reload) => RefreshIndicator(
          onRefresh: () async => reload(),
          child: ListView(
            physics: const AlwaysScrollableScrollPhysics(),
            padding: const EdgeInsets.fromLTRB(16, 16, 16, 32),
            children: [
              SettingsHint(l10n.accessTokensHint),
              FilledButton.icon(
                key: const Key('token-new'),
                onPressed: () => unawaited(_create(list)),
                icon: const Icon(Icons.add),
                label: Text(l10n.accessTokenNew),
              ),
              const SizedBox(height: 16),
              if (list.tokens.isEmpty)
                Text(
                  l10n.accessTokensEmpty,
                  style: TextStyle(color: colors.mutedForeground),
                ),
              for (final token in list.tokens)
                Padding(
                  padding: const EdgeInsets.only(bottom: 8),
                  child: _TokenCard(
                    token: token,
                    onRevoke: token.revoked || _busy
                        ? null
                        : () => unawaited(_revoke(token)),
                  ),
                ),
              const SizedBox(height: 8),
              ExpansionTile(
                key: const Key('token-setup'),
                title: Text(l10n.accessTokenSetup),
                tilePadding: EdgeInsets.zero,
                shape: const Border(),
                children: [McpSetup(url: list.mcpUrl)],
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _TokenCard extends StatelessWidget {
  const _TokenCard({required this.token, required this.onRevoke});

  final AccessToken token;
  final VoidCallback? onRevoke;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final textTheme = Theme.of(context).textTheme;
    final locale = l10n.localeName;
    final muted = textTheme.bodySmall?.copyWith(color: colors.mutedForeground);
    final state = token.revoked
        ? l10n.accessTokenRevoked
        : token.expired(DateTime.now())
        ? l10n.accessTokenExpired
        : null;
    final projects = token.allProjects
        ? l10n.accessTokenAllProjects
        : token.projects.isEmpty
        ? '–'
        : token.projects.map((project) => project.label).join(', ');
    return OrcaCard(
      child: Column(
        key: Key('token-${token.id}'),
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  token.name,
                  style: textTheme.titleSmall?.copyWith(
                    color: state == null ? null : colors.mutedForeground,
                  ),
                ),
              ),
              const SizedBox(width: 8),
              Text('…${token.hint}', style: muted),
            ],
          ),
          const SizedBox(height: 6),
          Wrap(
            spacing: 6,
            runSpacing: 6,
            children: [
              Pill(label: _scopeLabel(l10n, token.scope), tone: Tone.info),
              if (state != null) Pill(label: state),
            ],
          ),
          const SizedBox(height: 8),
          Text(projects, style: muted),
          Text(switch (token.expiresAt) {
            final date? => l10n.accessTokenExpiresOn(dateLabel(date, locale)),
            null => l10n.accessTokenNoExpiry,
          }, style: muted),
          Text(switch (token.lastUsedAt) {
            final date? => l10n.accessTokenLastUsed(dateLabel(date, locale)),
            null => l10n.accessTokenNotUsed,
          }, style: muted),
          if (!token.revoked)
            Align(
              alignment: Alignment.centerRight,
              child: TextButton(
                key: Key('token-revoke-${token.id}'),
                onPressed: onRevoke,
                style: TextButton.styleFrom(
                  foregroundColor: colors.danger.foreground,
                ),
                child: Text(l10n.accessTokenRevoke),
              ),
            ),
        ],
      ),
    );
  }
}

/// The form for a new token; after creating it shows the token once, with the ways to connect a tool.
class CreateAccessTokenScreen extends StatefulWidget {
  const CreateAccessTokenScreen({
    required this.api,
    required this.list,
    super.key,
  });

  final OrcaApiClient api;
  final AccessTokenList list;

  @override
  State<CreateAccessTokenScreen> createState() =>
      _CreateAccessTokenScreenState();
}

class _CreateAccessTokenScreenState extends State<CreateAccessTokenScreen> {
  final TextEditingController _name = TextEditingController();
  AccessTokenScope _scope = AccessTokenScope.read;
  bool _allProjects = true;
  final Set<String> _projects = <String>{};

  /// Days until the token expires; `null` = never.
  int? _expiry = 90;
  bool _busy = false;
  String? _nameProblem;
  String? _projectsProblem;
  CreatedAccessToken? _created;

  @override
  void dispose() {
    _name.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    final l10n = AppLocalizations.of(context);
    final name = _name.text.trim();
    setState(() {
      _nameProblem = name.isEmpty ? l10n.accessTokenNameRequired : null;
      _projectsProblem = !_allProjects && _projects.isEmpty
          ? l10n.accessTokenProjectsRequired
          : null;
    });
    if (_nameProblem != null || _projectsProblem != null) {
      return;
    }
    final created = await runBusy(
      this,
      (busy) => setState(() => _busy = busy),
      () => widget.api.createAccessToken(
        name: name,
        scope: _scope,
        allProjects: _allProjects,
        projectIds: _projects.toList(),
        expiresInDays: _expiry,
      ),
      failure: l10n.accessTokenCreateFailed,
    );
    if (created != null && mounted) {
      setState(() => _created = created);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final created = _created;
    return Scaffold(
      appBar: AppBar(
        title: Text(
          created == null ? l10n.accessTokenNew : l10n.accessTokenCreatedTitle,
        ),
      ),
      body: created == null ? _form(l10n) : _result(l10n, created),
    );
  }

  Widget _heading(String text) => Padding(
    padding: const EdgeInsets.only(top: 20, bottom: 4),
    child: Text(text, style: Theme.of(context).textTheme.titleSmall),
  );

  Widget _form(AppLocalizations l10n) {
    final colors = OrcaColors.of(context);
    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 16, 16, 32),
      children: [
        TextField(
          key: const Key('token-name'),
          controller: _name,
          maxLength: accessTokenNameMax,
          decoration: InputDecoration(
            labelText: l10n.accessTokenName,
            hintText: l10n.accessTokenNameHint,
            errorText: _nameProblem,
            counterText: '',
          ),
        ),
        _heading(l10n.accessTokenScope),
        RadioGroup<AccessTokenScope>(
          groupValue: _scope,
          onChanged: (scope) => setState(() => _scope = scope ?? _scope),
          child: Column(
            children: [
              RadioListTile(
                key: const Key('token-scope-read'),
                contentPadding: EdgeInsets.zero,
                value: AccessTokenScope.read,
                title: Text(l10n.accessTokenScopeRead),
                subtitle: Text(l10n.accessTokenScopeReadHint),
              ),
              RadioListTile(
                key: const Key('token-scope-propose'),
                contentPadding: EdgeInsets.zero,
                value: AccessTokenScope.propose,
                title: Text(l10n.accessTokenScopePropose),
                subtitle: Text(l10n.accessTokenScopeProposeHint),
              ),
            ],
          ),
        ),
        _heading(l10n.accessTokenProjects),
        RadioGroup<bool>(
          groupValue: _allProjects,
          onChanged: (all) =>
              setState(() => _allProjects = all ?? _allProjects),
          child: Column(
            children: [
              RadioListTile(
                key: const Key('token-all-projects'),
                contentPadding: EdgeInsets.zero,
                value: true,
                title: Text(l10n.accessTokenAllProjects),
                subtitle: Text(l10n.accessTokenAllProjectsHint),
              ),
              RadioListTile(
                key: const Key('token-some-projects'),
                contentPadding: EdgeInsets.zero,
                value: false,
                title: Text(l10n.accessTokenSelectedProjects),
              ),
            ],
          ),
        ),
        if (!_allProjects)
          for (final project in widget.list.projects)
            CheckboxListTile(
              key: Key('token-project-${project.id}'),
              contentPadding: const EdgeInsets.only(left: 24),
              controlAffinity: ListTileControlAffinity.leading,
              value: _projects.contains(project.id),
              title: Text(project.label),
              onChanged: (on) => setState(() {
                if (on ?? false) {
                  _projects.add(project.id);
                } else {
                  _projects.remove(project.id);
                }
              }),
            ),
        if (_projectsProblem case final problem?)
          Text(problem, style: TextStyle(color: colors.danger.foreground)),
        _heading(l10n.accessTokenExpiry),
        Wrap(
          spacing: 8,
          runSpacing: 8,
          children: [
            for (final (days, label) in [
              (30, l10n.accessTokenExpiryDays(30)),
              (90, l10n.accessTokenExpiryDays(90)),
              (365, l10n.accessTokenExpiryYear),
              (null, l10n.accessTokenExpiryNever),
            ])
              ChoiceChip(
                key: Key('token-expiry-${days ?? 'never'}'),
                label: Text(label),
                selected: _expiry == days,
                onSelected: (_) => setState(() => _expiry = days),
              ),
          ],
        ),
        const SizedBox(height: 24),
        FilledButton(
          key: const Key('token-create'),
          onPressed: _busy ? null : () => unawaited(_submit()),
          child: Text(l10n.accessTokenCreate),
        ),
      ],
    );
  }

  Widget _result(AppLocalizations l10n, CreatedAccessToken created) {
    final warning = OrcaColors.of(context).tone(Tone.warning);
    return ListView(
      key: const Key('token-created'),
      padding: const EdgeInsets.fromLTRB(16, 16, 16, 32),
      children: [
        Text(
          created.accessToken.name,
          style: Theme.of(context).textTheme.titleMedium,
        ),
        const SizedBox(height: 12),
        Container(
          padding: const EdgeInsets.all(12),
          decoration: BoxDecoration(
            color: warning.background,
            borderRadius: BorderRadius.circular(10),
          ),
          child: Text(
            l10n.accessTokenCreatedWarning,
            style: TextStyle(color: warning.foreground),
          ),
        ),
        const SizedBox(height: 12),
        CopyBox(key: const Key('token-value'), text: created.token),
        _heading(l10n.accessTokenSetup),
        McpSetup(url: widget.list.mcpUrl, token: created.token),
        const SizedBox(height: 16),
        FilledButton(
          key: const Key('token-done'),
          onPressed: () => Navigator.of(context).pop(),
          child: Text(l10n.accessTokenDone),
        ),
      ],
    );
  }
}

/// The configuration of Claude Code, Claude Desktop and Cursor for this server; one of them is shown.
class McpSetup extends StatefulWidget {
  const McpSetup({required this.url, this.token, super.key});

  final String url;

  /// `null` shows a placeholder instead of a token.
  final String? token;

  @override
  State<McpSetup> createState() => _McpSetupState();
}

class _McpSetupState extends State<McpSetup> {
  McpClient _client = McpClient.claudeCode;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final hint = switch (_client) {
      McpClient.claudeCode => l10n.accessTokenClaudeCodeHint,
      McpClient.claudeDesktop => l10n.accessTokenClaudeDesktopHint,
      McpClient.cursor => l10n.accessTokenCursorHint,
    };
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Wrap(
          spacing: 8,
          runSpacing: 8,
          children: [
            // Product names are not translated.
            for (final (client, label) in const [
              (McpClient.claudeCode, 'Claude Code'),
              (McpClient.claudeDesktop, 'Claude Desktop'),
              (McpClient.cursor, 'Cursor'),
            ])
              ChoiceChip(
                key: Key('mcp-${client.name}'),
                label: Text(label),
                selected: _client == client,
                showCheckmark: false,
                onSelected: (_) => setState(() => _client = client),
              ),
          ],
        ),
        const SizedBox(height: 8),
        Text(
          widget.token == null
              ? '$hint ${l10n.accessTokenSetupPlaceholder}'
              : hint,
          style: TextStyle(color: OrcaColors.of(context).mutedForeground),
        ),
        const SizedBox(height: 8),
        CopyBox(
          text: mcpSnippet(_client, widget.url, widget.token ?? '<token>'),
        ),
      ],
    );
  }
}

/// Monospace text with a button that copies it.
class CopyBox extends StatefulWidget {
  const CopyBox({required this.text, super.key});

  final String text;

  @override
  State<CopyBox> createState() => _CopyBoxState();
}

class _CopyBoxState extends State<CopyBox> {
  String? _copied;

  Future<void> _copy() async {
    final text = widget.text;
    await Clipboard.setData(ClipboardData(text: text));
    if (mounted) {
      setState(() => _copied = text);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final copied = _copied == widget.text;
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.fromLTRB(12, 10, 12, 4),
      decoration: BoxDecoration(
        color: OrcaColors.of(context).muted,
        borderRadius: BorderRadius.circular(10),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.end,
        children: [
          SizedBox(
            width: double.infinity,
            child: SelectableText(
              widget.text,
              style: const TextStyle(fontFamily: 'monospace', fontSize: 12),
            ),
          ),
          TextButton.icon(
            onPressed: () => unawaited(_copy()),
            icon: Icon(copied ? Icons.check : Icons.copy, size: 16),
            label: Text(copied ? l10n.accessTokenCopied : l10n.accessTokenCopy),
          ),
        ],
      ),
    );
  }
}
