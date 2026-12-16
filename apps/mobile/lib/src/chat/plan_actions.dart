import 'package:orca_mobile/src/api/models/plans.dart';

/// Loads, approves or rejects a plan (plan card in the chat, FR-MOB-08).
abstract interface class PlanActions {
  Future<Plan> loadPlan(String planId);
  Future<Plan> approvePlan(String planId);
  Future<Plan> rejectPlan(String planId);
}
