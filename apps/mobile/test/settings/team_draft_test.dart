import 'package:flutter_test/flutter_test.dart';
import 'package:orca_mobile/src/api/models/settings.dart';
import 'package:orca_mobile/src/settings/team_draft.dart';
import 'package:orca_mobile/src/settings/validators.dart';

TeamDraft validTeam() => TeamDraft(
  name: 'Team App',
  handle: 'App',
  agents: [AgentDraft(name: 'Frontend', handle: 'frontend', model: 'sonnet')],
);

void main() {
  group('validateTeam (same rules as TeamInput on the server)', () {
    test('accepts a valid team', () {
      expect(validateTeam(validTeam()), isEmpty);
    });

    test('flags missing names and invalid handles', () {
      final team = TeamDraft(
        name: ' ',
        handle: '-app',
        agents: [AgentDraft(name: '', handle: 'Front End')],
      );
      expect(validateTeam(team), {
        'name': FieldProblem.required,
        'handle': FieldProblem.handle,
        'agents.0.name': FieldProblem.required,
        'agents.0.handle': FieldProblem.handle,
      });
    });

    test('handles must be unique, also against the team', () {
      final team = validTeam()
        ..agents.addAll([
          AgentDraft(name: 'Two', handle: 'frontend'),
          AgentDraft(name: 'Three', handle: 'app'),
        ]);
      expect(validateTeam(team), {
        'agents.1.handle': FieldProblem.duplicateHandle,
        'agents.2.handle': FieldProblem.duplicateHandle,
      });
    });

    test('Codex agents cannot use approved commands; commands are checked', () {
      final team = validTeam()
        ..agents.add(
          AgentDraft(
            name: 'Codex',
            handle: 'codex',
            capability: 'codex',
            permissionMode: PermissionMode.editAndRun,
            allowedCommands: 'pnpm test\nrm -rf / && echo',
          ),
        );
      expect(validateTeam(team), {
        'agents.1.permissionMode': FieldProblem.codexEditAndRun,
        'agents.1.allowedCommands': FieldProblem.command,
      });
    });

    test('models and aliases follow the server patterns', () {
      final team = validTeam();
      team.agents.first
        ..model = 'claude sonnet'
        ..repositoryAliases = 'web, -api';
      expect(validateTeam(team), {
        'agents.0.model': FieldProblem.model,
        'agents.0.repositoryAliases': FieldProblem.alias,
      });
    });
  });

  test('toJson sends trimmed values in the shape of TeamInput', () {
    final team = validTeam();
    team.agents.first
      ..repositoryAliases = 'web, api'
      ..permissionMode = PermissionMode.editAndRun
      ..allowedCommands = 'pnpm test\n\n npm run build ';
    expect(team.toJson(), {
      'name': 'Team App',
      'handle': 'app',
      'task': '',
      'goal': '',
      'description': '',
      'workingMode': '',
      'agents': [
        {
          'name': 'Frontend',
          'handle': 'frontend',
          'rolePrompt': '',
          'capability': 'claude',
          'repositoryAliases': ['web', 'api'],
          'permissions': {
            'mode': 'edit_and_run',
            'allowedCommands': ['pnpm test', 'npm run build'],
          },
          'model': 'sonnet',
          'effort': null,
          'providerId': null,
        },
      ],
    });
  });

  test('Git addresses like isValidGitUrl in the protocol', () {
    expect(
      isValidGitUrl('https://github.com/oldjazjef/hello-orca.git'),
      isTrue,
    );
    expect(isValidGitUrl('git@github.com:oldjazjef/hello-orca.git'), isTrue);
    expect(isValidGitUrl('ssh://git@example.com:2222/repo.git'), isTrue);
    expect(isValidGitUrl('https://user:token@github.com/x/y.git'), isFalse);
    expect(isValidGitUrl('https://user@github.com/x/y.git'), isFalse);
    expect(isValidGitUrl('http://github.com/x/y.git'), isFalse);
    expect(isValidGitUrl('https://github.com/'), isFalse);
    expect(checkBranch('feature/x'), isNull);
    expect(checkBranch('a..b'), FieldProblem.branch);
  });

  test('model suggestions follow the provider, else the capability', () {
    expect(modelSuggestions('codex', null).first, 'gpt-6.2-sol');
    expect(
      modelSuggestions(
        'claude',
        const ModelProviderSummary(
          id: 'p',
          name: 'Ollama',
          kind: ProviderKind.openaiCompatible,
        ),
      ),
      contains('qwen3-coder'),
    );
  });
}
