export type Source='beta'|'modern';
export interface MigrationPreview {
  source:Source;
  names:string[];
  connections:string[];
  login:string[];
  skipped:string[];
  signature:string;
  imported:boolean;
  available:boolean;
}
export interface MigrationResult {
  names:string[]; copied:string[]; skipped:string[]; backup?:string; detail?:string;
}
