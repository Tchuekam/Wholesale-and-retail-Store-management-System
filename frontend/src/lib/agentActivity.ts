import type { TranslationKey } from './i18n';

/**
 * What each of the agent's tools is doing, in the words a shopkeeper uses.
 *
 * The chat shows these while the agent works ("Checking stock…") and as the
 * steps under an answer, instead of the tools' internal names
 * ("get_reorder_list"). A tool the map does not know yet reads "Working on
 * it"; test-agent-markdown.mjs fails when a tool of the hub is missing here.
 */
const TOOL_ACTIVITY = {
  get_sales_report: 'sales',
  search_sales: 'sales',
  get_z_report: 'sales',
  compare_periods: 'sales',
  analyze_hourly_heatmap: 'sales',
  analyze_basket_pairs: 'sales',
  analyze_category_performance: 'sales',

  get_store_overview: 'overview',
  get_daily_briefing: 'overview',
  check_store_health_checklist: 'overview',
  get_proactive_intelligence: 'overview',
  run_executive_playbook: 'overview',

  search_products: 'products',
  analyze_abc_inventory: 'products',

  get_reorder_list: 'stock',
  get_stock_history: 'stock',
  build_replenishment_plan: 'stock',
  auto_draft_reorder_pos: 'stock',

  search_customers: 'customers',
  create_customer: 'customers',
  create_customer_campaign: 'customers',
  adjust_loyalty_points: 'customers',

  list_dues: 'dues',
  prioritize_debt_collection: 'dues',
  record_due_payment: 'dues',
  create_due: 'dues',

  list_purchase_orders: 'purchasing',
  list_suppliers: 'purchasing',
  receive_purchase_order: 'purchasing',
  update_purchase_order_status: 'purchasing',
  create_purchase_order: 'purchasing',
  create_supplier: 'purchasing',

  list_expenses: 'expenses',
  create_expense: 'expenses',

  list_staff: 'staff',
  create_staff: 'staff',
  toggle_staff_active: 'staff',
  get_audit_logs: 'staff',

  list_devices: 'devices',
  revoke_device: 'devices',

  calculate_pricing: 'pricing',
  optimize_product_pricing: 'pricing',
  apply_price_optimizations: 'pricing',
  bulk_price_update: 'pricing',
  diagnose_profit_leaks: 'pricing',
  create_promo_bundle: 'pricing',

  get_predictions: 'forecast',
  detect_anomalies: 'forecast',
  run_what_if_simulation: 'forecast',

  web_search: 'web',
  deep_research: 'web',
  fetch_web_page: 'web',

  get_exchange_rates: 'fx',

  generate_document: 'document',
  generate_executive_pack: 'document',
  generate_supplier_rfq: 'document',
  export_store_backup_summary: 'document',

  save_memory: 'memory',
  list_memories: 'memory',
  delete_memory: 'memory',

  analyze_attached_image: 'image',

  list_my_stores: 'stores',
  compare_my_stores: 'stores',
  generate_multi_store_report: 'stores',

  update_store_settings: 'settings',
  create_category: 'settings',

  create_product: 'changes',
  update_product: 'changes',
  adjust_stock: 'changes',
  bulk_import_products: 'changes',

  navigate_to: 'navigate',

  discover_skills: 'skills',
  get_ai_pool_status: 'skills',
} as const;

export type AgentActivity = (typeof TOOL_ACTIVITY)[keyof typeof TOOL_ACTIVITY] | 'working';

export const KNOWN_AGENT_TOOLS: readonly string[] = Object.keys(TOOL_ACTIVITY);

export function toolActivity(tool: string | null | undefined): AgentActivity {
  return (tool && (TOOL_ACTIVITY as Record<string, AgentActivity>)[tool]) || 'working';
}

/** The translation key for what a tool is doing, e.g. "Checking stock". */
export function toolActivityKey(tool: string | null | undefined): TranslationKey {
  return `agent.activity.${toolActivity(tool)}` as TranslationKey;
}
