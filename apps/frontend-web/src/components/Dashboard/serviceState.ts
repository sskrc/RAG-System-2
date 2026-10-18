/**
 * How the dashboard shows a service: from what the background round found
 * (`Reach` of /system/services, api.generated.ts) and what the page knows
 * itself (`checking` before the first answer, `not_configured`). One type for
 * the topology and the benchmark cards, which each declared their own (AR-83).
 */
export type ServiceState = 'operational' | 'down' | 'warning' | 'checking' | 'not_monitored' | 'not_configured';
