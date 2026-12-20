export class ActionFailure {
  constructor(status: number, data: Record<string, any>);
  status: number;
  data: Record<string, any>;
}
export function fail(status?: number, data?: Record<string, any>): ActionFailure;
