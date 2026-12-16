import 'package:orca_mobile/src/api/models/plans.dart';

/// Lädt, gibt frei oder lehnt einen Plan ab (Plan-Karte im Chat, FR-MOB-08).
abstract interface class PlanActions {
  Future<Plan> loadPlan(String planId);
  Future<Plan> approvePlan(String planId);
  Future<Plan> rejectPlan(String planId);
}

/// Beantwortet eine Frage eines Agents über ihre Karte (Hauptchat oder Thread).
abstract interface class QuestionActions {
  Future<void> answerQuestion(String questionId, {int? choice, String text});
}
