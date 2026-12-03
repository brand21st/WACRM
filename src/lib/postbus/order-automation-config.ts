import {
  automaticFulfillmentGaps,
  parseOrderAutomationSettings,
  type OrderAutomationSettings,
} from '@/lib/orders/settings'

import { missingMerchantScopes } from './merchant-client'

export const ORDER_AUTOMATION_COLUMNS =
  'id, account_id, order_automation, merchant_api_base_url, merchant_api_key_encrypted, merchant_api_last_tested_at, merchant_api_last_test_result, merchant_api_scopes'

export const MERCHANT_TEST_RESULT_CODES = [
  'connection_successful',
  'missing_scopes',
  'authentication_failed',
  'configuration_missing',
  'rate_limited',
  'connection_error',
  'api_error',
] as const
export type MerchantTestResultCode = (typeof MERCHANT_TEST_RESULT_CODES)[number]

export interface OrderAutomationRow {
  id: string
  account_id: string
  order_automation: unknown
  merchant_api_base_url: string | null
  merchant_api_key_encrypted: string | null
  merchant_api_last_tested_at: string | null
  merchant_api_last_test_result: string | null
  merchant_api_scopes: string[] | null
}

/** What the browser sees. Never includes the key, encrypted or not. */
export interface OrderAutomationPublicConfig {
  settings: OrderAutomationSettings
  has_merchant_api_key: boolean
  merchant_api_base_url: string | null
  merchant_api_last_tested_at: string | null
  merchant_api_last_test_result: MerchantTestResultCode | null
  merchant_api_scopes: string[]
  missing_scopes: string[]
  fulfillment_gaps: string[]
}

function testCode(raw: string | null | undefined): MerchantTestResultCode | null {
  return raw && (MERCHANT_TEST_RESULT_CODES as readonly string[]).includes(raw)
    ? (raw as MerchantTestResultCode)
    : null
}

export function toOrderAutomationPublic(
  row: OrderAutomationRow | null,
): OrderAutomationPublicConfig {
  const settings = parseOrderAutomationSettings(row?.order_automation)
  const scopes = Array.isArray(row?.merchant_api_scopes) ? row.merchant_api_scopes : []
  const tested = Boolean(row?.merchant_api_last_tested_at)
  return {
    settings,
    has_merchant_api_key: Boolean(row?.merchant_api_key_encrypted),
    merchant_api_base_url: row?.merchant_api_base_url ?? null,
    merchant_api_last_tested_at: row?.merchant_api_last_tested_at ?? null,
    merchant_api_last_test_result: testCode(row?.merchant_api_last_test_result),
    merchant_api_scopes: scopes,
    // Only meaningful after a successful test has recorded scopes.
    missing_scopes: tested && scopes.length ? missingMerchantScopes(scopes) : [],
    fulfillment_gaps: automaticFulfillmentGaps(settings),
  }
}
