import 'package:orca_mobile/src/api/models/knowledge_graph.dart';
import 'package:orca_mobile/src/api/models/plans.dart';

/// Loads, approves or rejects a plan (plan card in the chat, FR-MOB-08).
abstract interface class PlanActions {
  Future<Plan> loadPlan(String planId);
  Future<Plan> approvePlan(String planId);
  Future<Plan> rejectPlan(String planId);
}

/// Answers an agent's question via its card (main chat or thread).
abstract interface class QuestionActions {
  Future<void> answerQuestion(String questionId, {int? choice, String text});
}

/// Decides on a job whose automatic chain has reached its limit (loop protection).
abstract interface class ChainActions {
  /// [proceed] gives the chain its limits once more; otherwise its waiting jobs are cancelled.
  Future<void> decideChain(String jobId, {required bool proceed});
}

/// Answers a "Related knowledge" card of the kind `ask` (main chat or thread).
abstract interface class KnowledgeHintActions {
  /// Sends the answer; returns the card as it is afterwards.
  Future<KnowledgeHint> answerHint(String hintId, KnowledgeHintChoice choice);
}
