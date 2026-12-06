import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/api/models/chat.dart';
import 'package:orca_mobile/src/chat/mentions.dart';

/// Maximale Länge einer Nachricht (`MESSAGE_MAX_LENGTH` im Server).
const int messageMaxLength = 10000;

/// Eingabefeld mit @mention-Vervollständigung (FR-MOB-05). Die Vorschläge kommen vom Server.
class Composer extends StatefulWidget {
  const Composer({
    required this.candidates,
    required this.onSend,
    this.hintText = 'Nachricht schreiben, @ für Erwähnungen',
    super.key,
  });

  final List<MentionCandidate> candidates;
  final String hintText;

  /// Sendet den getrimmten Text. Wirft die Methode, zeigt das Feld den Fehler. `null`: Senden ist gesperrt.
  final Future<void> Function(String body)? onSend;

  @override
  State<Composer> createState() => _ComposerState();
}

class _ComposerState extends State<Composer> {
  final TextEditingController _text = TextEditingController();
  bool _sending = false;
  String? _error;

  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  MentionQuery? get _activeQuery {
    final selection = _text.selection;
    if (!selection.isValid || !selection.isCollapsed) {
      return null;
    }
    return activeMentionQuery(_text.text, selection.baseOffset);
  }

  void _pick(MentionQuery query, MentionCandidate candidate) {
    final result = applyMentionCandidate(_text.text, query, candidate.handle);
    _text.value = TextEditingValue(
      text: result.text,
      selection: TextSelection.collapsed(offset: result.cursor),
    );
    setState(() {});
  }

  Future<void> _send() async {
    final send = widget.onSend;
    if (send == null) {
      return;
    }
    final body = _text.text.trim();
    if (body.isEmpty) {
      setState(() => _error = 'Bitte eine Nachricht eingeben.');
      return;
    }
    if (body.length > messageMaxLength) {
      setState(() => _error = 'Höchstens $messageMaxLength Zeichen erlaubt.');
      return;
    }
    setState(() {
      _sending = true;
      _error = null;
    });
    try {
      await send(body);
      if (mounted) {
        _text.clear();
      }
    } on Object catch (error) {
      if (mounted) {
        setState(() => _error = error.toString());
      }
    } finally {
      if (mounted) {
        setState(() => _sending = false);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final query = _activeQuery;
    final suggestions = query == null
        ? const <MentionCandidate>[]
        : filterMentionCandidates(widget.candidates, query.query);
    return SafeArea(
      top: false,
      child: Material(
        elevation: 4,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (suggestions.isNotEmpty)
              SizedBox(
                height: 48,
                child: ListView(
                  scrollDirection: Axis.horizontal,
                  padding: const EdgeInsets.symmetric(horizontal: 8),
                  children: [
                    for (final candidate in suggestions)
                      Padding(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 4,
                          vertical: 6,
                        ),
                        child: ActionChip(
                          key: Key('mention-${candidate.handle}'),
                          avatar: Icon(
                            candidate.kind == MentionKind.agent
                                ? Icons.smart_toy_outlined
                                : Icons.person_outline,
                            size: 18,
                          ),
                          label: Text(
                            '@${candidate.handle} · ${candidate.label}',
                          ),
                          onPressed: () => _pick(query!, candidate),
                        ),
                      ),
                  ],
                ),
              ),
            Padding(
              padding: const EdgeInsets.fromLTRB(12, 8, 8, 8),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.end,
                children: [
                  Expanded(
                    child: TextField(
                      key: const Key('composer-field'),
                      controller: _text,
                      minLines: 1,
                      maxLines: 5,
                      maxLength: messageMaxLength,
                      decoration: InputDecoration(
                        hintText: widget.hintText,
                        errorText: _error,
                        border: const OutlineInputBorder(),
                        counterText: '',
                      ),
                      onChanged: (_) => setState(() {}),
                    ),
                  ),
                  const SizedBox(width: 8),
                  IconButton.filled(
                    key: const Key('send-button'),
                    onPressed: _sending || widget.onSend == null ? null : _send,
                    icon: _sending
                        ? const SizedBox(
                            height: 18,
                            width: 18,
                            child: CircularProgressIndicator(strokeWidth: 2),
                          )
                        : const Icon(Icons.send),
                    tooltip: 'Senden',
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}
