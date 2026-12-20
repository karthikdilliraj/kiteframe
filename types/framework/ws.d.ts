export function hub(): {
  size: number;
  add(ws: any, identity?: any): void;
  remove(ws: any): void;
  send(ws: any, data: any): boolean;
  sendTo(identity: any, data: any): void;
  broadcast(data: any): void;
};
