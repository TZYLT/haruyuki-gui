export type WorkspaceAttachment =
  | {
      readonly kind: "image";
      readonly name: string;
      readonly mimeType: string;
      readonly dataBase64: string;
    }
  | { readonly kind: "text"; readonly name: string; readonly text: string };

export interface WorkspaceMessageAttachments {
  readonly attachments: readonly WorkspaceAttachment[];
  readonly clientMessageId?: string;
}
