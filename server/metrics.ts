/** Lightweight Prometheus-compatible metrics without external dependencies. */
export class Metrics {
  private readonly startedAt = Date.now();
  private readonly requestCounts = new Map<string, number>();
  private readonly durationSums = new Map<string, number>();
  private readonly durationCounts = new Map<string, number>();

  observeHttpRequest(method: string, route: string, status: number, durationMs: number): void {
    const labels = `method="${method}",route="${escapeLabel(route)}",status="${status}"`;
    this.requestCounts.set(labels, (this.requestCounts.get(labels) ?? 0) + 1);
    this.durationSums.set(labels, (this.durationSums.get(labels) ?? 0) + durationMs / 1000);
    this.durationCounts.set(labels, (this.durationCounts.get(labels) ?? 0) + 1);
  }

  renderPrometheus(pendingApprovals?: { payments: number; activities: number }): string {
    const lines: string[] = [];
    lines.push('# HELP esociety_uptime_seconds Process uptime in seconds');
    lines.push('# TYPE esociety_uptime_seconds gauge');
    lines.push(`esociety_uptime_seconds ${((Date.now() - this.startedAt) / 1000).toFixed(2)}`);

    const mem = process.memoryUsage();
    lines.push('# HELP esociety_process_resident_memory_bytes Resident memory size in bytes');
    lines.push('# TYPE esociety_process_resident_memory_bytes gauge');
    lines.push(`esociety_process_resident_memory_bytes ${mem.rss}`);
    lines.push('# HELP esociety_process_heap_used_bytes Heap memory used in bytes');
    lines.push('# TYPE esociety_process_heap_used_bytes gauge');
    lines.push(`esociety_process_heap_used_bytes ${mem.heapUsed}`);

    lines.push('# HELP esociety_http_requests_total Total HTTP requests processed');
    lines.push('# TYPE esociety_http_requests_total counter');
    for (const [labels, count] of this.requestCounts.entries()) {
      lines.push(`esociety_http_requests_total{${labels}} ${count}`);
    }

    lines.push('# HELP esociety_http_request_duration_seconds_sum Total time spent serving HTTP requests');
    lines.push('# TYPE esociety_http_request_duration_seconds_sum counter');
    for (const [labels, sum] of this.durationSums.entries()) {
      lines.push(`esociety_http_request_duration_seconds_sum{${labels}} ${sum.toFixed(6)}`);
    }
    lines.push('# HELP esociety_http_request_duration_seconds_count Number of timed HTTP requests');
    lines.push('# TYPE esociety_http_request_duration_seconds_count counter');
    for (const [labels, count] of this.durationCounts.entries()) {
      lines.push(`esociety_http_request_duration_seconds_count{${labels}} ${count}`);
    }

    if (pendingApprovals) {
      lines.push('# HELP esociety_pending_payment_approvals Payment requests awaiting checker approval');
      lines.push('# TYPE esociety_pending_payment_approvals gauge');
      lines.push(`esociety_pending_payment_approvals ${pendingApprovals.payments}`);
      lines.push('# HELP esociety_pending_activity_approvals Activities awaiting checker approval');
      lines.push('# TYPE esociety_pending_activity_approvals gauge');
      lines.push(`esociety_pending_activity_approvals ${pendingApprovals.activities}`);
    }
    lines.push('');
    return lines.join('\n');
  }
}

function escapeLabel(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}
