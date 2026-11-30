import { indexDocument, reconcileUnindexedDocuments } from './auditoriaIndexService.ts';
import { getDriveFileStream } from './googleDriveService.ts';

export interface WorkerLoopOptions {
  intervalMs?: number;
  batchSize?: number;
  workerId?: string;
  reconcileBeforeBatch?: boolean;
  downloadFileBuffer?: (driveFileId: string) => Promise<Buffer>;
}

export interface ProcessBatchOptions {
  reconcile?: boolean;
  reconcileLimit?: number;
  downloadFileBuffer?: (driveFileId: string) => Promise<Buffer>;
}

const NON_RETRYABLE_STATUSES = new Set(['sem_camada_texto', 'tamanho_excedido', 'nao_indexavel']);

export class AuditoriaIndexingWorker {
  private isRunning: boolean = false;
  private isProcessingBatch: boolean = false;
  private intervalHandle: NodeJS.Timeout | null = null;
  private workerId: string;
  private lastRunAt: string | null = null;
  private lastError: string | null = null;
  private lastBatchSummary: {
    processedCount: number;
    failedCount: number;
    nonRetryableCount: number;
    scannedCount: number;
    reconciledCount: number;
  } | null = null;

  constructor(workerId?: string) {
    this.workerId = workerId || `worker_${process.pid}_${Math.random().toString(36).substring(2, 7)}`;
  }

  public getStatus() {
    return {
      workerId: this.workerId,
      isRunning: this.isRunning,
      isProcessingBatch: this.isProcessingBatch,
      lastRunAt: this.lastRunAt,
      lastError: this.lastError,
      lastBatchSummary: this.lastBatchSummary,
    };
  }

  private async defaultDownloadBuffer(driveFileId: string): Promise<Buffer> {
    const driveRes = await getDriveFileStream(driveFileId);
    const arrayBuf = await driveRes.arrayBuffer();
    return Buffer.from(arrayBuf);
  }

  /**
   * Processa itens pendentes na fila do Supabase com trava atômica e recuperação segura de travas expiradas.
   */
  public async processPendingBatch(
    supabaseAdmin: any,
    batchSize: number = 5,
    options: ProcessBatchOptions = {}
  ): Promise<number> {
    if (!supabaseAdmin || this.isProcessingBatch) return 0;

    this.isProcessingBatch = true;
    this.lastRunAt = new Date().toISOString();
    let reconciledCount = 0;

    try {
      // 0. Reconciliação controlada opcional (apenas quando explicitamente habilitada)
      if (options.reconcile) {
        try {
          const rec = await reconcileUnindexedDocuments(supabaseAdmin, {
            limit: options.reconcileLimit || Math.max(batchSize * 2, 20),
          });
          if (rec.ok) {
            reconciledCount = rec.enqueuedCount || 0;
          }
        } catch (recErr: any) {
          console.warn('[Worker] Erro na reconciliação opcional pré-lote:', recErr?.message || recErr);
        }
      }

      const nowStr = new Date().toISOString();
      const lockExpiryWindow = new Date(Date.now() - 10 * 60 * 1000).toISOString();

      // 1. Recuperação segura de travas presas (Stuck Locks > 10 min) respeitando max_retries
      try {
        const { data: stuckRows } = await supabaseAdmin
          .from('auditoria_documentos_status')
          .select('document_id, retry_count, max_retries')
          .eq('indexing_status', 'indexing')
          .lt('locked_at', lockExpiryWindow);

        if (Array.isArray(stuckRows) && stuckRows.length > 0) {
          for (const stuck of stuckRows) {
            const nextRetry = Number(stuck.retry_count || 0) + 1;
            const maxRetries = Number(stuck.max_retries || 3);
            const exhausted = nextRetry >= maxRetries;
            await supabaseAdmin
              .from('auditoria_documentos_status')
              .update({
                locked_at: null,
                locked_by: null,
                retry_count: nextRetry,
                indexing_status: exhausted ? 'erro_extracao' : 'pending',
                last_error: exhausted
                  ? 'Trava expirada após atingir o limite máximo de tentativas de indexação.'
                  : 'Trava expirada após 10 minutos; documento reenfileirado automaticamente.',
                updated_at: nowStr,
              })
              .eq('document_id', stuck.document_id);
          }
        }
      } catch (err: any) {
        console.warn('[Worker] Erro ao destravar tarefas presas:', err?.message);
      }

      // 2. Busca itens pendentes ou com erro elegíveis para retentativa
      let pendingDocs: any[] = [];
      try {
        const { data, error } = await supabaseAdmin
          .from('auditoria_documentos_status')
          .select('*')
          .or('indexing_status.eq.pending,indexing_status.eq.erro_extracao')
          .is('locked_at', null)
          .order('created_at', { ascending: true })
          .limit(Math.max(batchSize * 2, batchSize));

        if (error || !data) {
          this.lastBatchSummary = {
            processedCount: 0,
            failedCount: 0,
            nonRetryableCount: 0,
            scannedCount: 0,
            reconciledCount,
          };
          return 0;
        }

        pendingDocs = (Array.isArray(data) ? data : [])
          .filter((doc: any) => Number(doc?.retry_count || 0) < Number(doc?.max_retries || 3))
          .slice(0, batchSize);
      } catch {
        return 0;
      }

      if (pendingDocs.length === 0) {
        this.lastBatchSummary = {
          processedCount: 0,
          failedCount: 0,
          nonRetryableCount: 0,
          scannedCount: 0,
          reconciledCount,
        };
        return 0;
      }

      let processedCount = 0;
      let failedCount = 0;
      let nonRetryableCount = 0;
      const downloadFn = options.downloadFileBuffer || ((id: string) => this.defaultDownloadBuffer(id));

      for (const doc of pendingDocs) {
        const lockTime = new Date().toISOString();
        // Tenta adquirir trava atômica para o item
        const { data: lockedItem, error: lockErr } = await supabaseAdmin
          .from('auditoria_documentos_status')
          .update({
            locked_at: lockTime,
            locked_by: this.workerId,
            indexing_status: 'indexing',
            updated_at: lockTime,
          })
          .eq('document_id', doc.document_id)
          .is('locked_at', null)
          .select()
          .maybeSingle();

        if (lockErr || !lockedItem) {
          continue;
        }

        let pdfBuffer: Buffer | null = null;
        try {
          if (!doc.drive_file_id) {
            throw new Error(`ID do arquivo Google Drive não encontrado para o documento ${doc.document_id}.`);
          }

          pdfBuffer = await downloadFn(doc.drive_file_id);

          if (!pdfBuffer || pdfBuffer.length === 0) {
            throw new Error(`Arquivo PDF vazio retornado pelo Google Drive (${doc.drive_file_name}).`);
          }

          const res = await indexDocument({
            condoId: doc.condo_id,
            documentId: doc.document_id,
            driveFileId: doc.drive_file_id,
            driveFileName: doc.drive_file_name,
            category: doc.category,
            pdfBuffer,
            workerId: this.workerId,
            supabaseAdmin,
          });

          // Libera referência de memória imediatamente após extração/indexação
          pdfBuffer = null;

          if (res.ok) {
            processedCount++;
          } else if (NON_RETRYABLE_STATUSES.has(res.status)) {
            nonRetryableCount++;
            await supabaseAdmin
              .from('auditoria_documentos_status')
              .update({
                indexing_status: res.status,
                last_error: res.message || null,
                locked_at: null,
                locked_by: null,
                updated_at: new Date().toISOString(),
              })
              .eq('document_id', doc.document_id);
          } else if ((res as any).status === 'feature_not_configured') {
            await supabaseAdmin
              .from('auditoria_documentos_status')
              .update({
                indexing_status: 'pending',
                last_error: res.message || null,
                locked_at: null,
                locked_by: null,
                updated_at: new Date().toISOString(),
              })
              .eq('document_id', doc.document_id);
          } else {
            failedCount++;
            await supabaseAdmin
              .from('auditoria_documentos_status')
              .update({
                indexing_status: 'erro_extracao',
                retry_count: Number(doc.retry_count || 0) + 1,
                last_error: res.message || 'Falha na extração/publicação do documento.',
                locked_at: null,
                locked_by: null,
                updated_at: new Date().toISOString(),
              })
              .eq('document_id', doc.document_id);
          }
        } catch (err: any) {
          pdfBuffer = null;
          failedCount++;
          console.error(`[Worker] Exceção ao processar documento ${doc.document_id}:`, err?.message);
          await supabaseAdmin
            .from('auditoria_documentos_status')
            .update({
              indexing_status: 'erro_extracao',
              retry_count: Number(doc.retry_count || 0) + 1,
              last_error: err?.message || 'Exceção não tratada no worker.',
              locked_at: null,
              locked_by: null,
              updated_at: new Date().toISOString(),
            })
            .eq('document_id', doc.document_id);
        }
      }

      this.lastError = null;
      this.lastBatchSummary = {
        processedCount,
        failedCount,
        nonRetryableCount,
        scannedCount: pendingDocs.length,
        reconciledCount,
      };
      return processedCount;
    } catch (batchErr: any) {
      this.lastError = batchErr?.message || String(batchErr);
      return 0;
    } finally {
      this.isProcessingBatch = false;
    }
  }

  /**
   * Inicia o loop contínuo de escuta da fila do worker em segundo plano.
   */
  public start(supabaseAdmin: any, options: WorkerLoopOptions = {}): void {
    if (this.isRunning) return;
    this.isRunning = true;

    const intervalMs = Math.max(Number(options.intervalMs || 15000), 1000);
    const batchSize = Math.max(Number(options.batchSize || 5), 1);

    console.log(`[Worker ${this.workerId}] Serviço de indexação em segundo plano iniciado (Intervalo: ${intervalMs}ms).`);

    const tick = async () => {
      try {
        await this.processPendingBatch(supabaseAdmin, batchSize, {
          reconcile: Boolean(options.reconcileBeforeBatch),
          downloadFileBuffer: options.downloadFileBuffer,
        });
      } catch (err: any) {
        this.lastError = err?.message || String(err);
        console.error(`[Worker ${this.workerId}] Erro no ciclo de execução:`, err?.message);
      }
    };

    void tick();
    this.intervalHandle = setInterval(() => {
      void tick();
    }, intervalMs);
  }

  /**
   * Interrompe o worker de forma graciosa.
   */
  public stop(): void {
    if (!this.isRunning) return;
    this.isRunning = false;
    if (this.intervalHandle) {
      clearInterval(this.intervalHandle);
      this.intervalHandle = null;
    }
    console.log(`[Worker ${this.workerId}] Serviço de indexação interrompido.`);
  }
}

export const auditoriaWorker = new AuditoriaIndexingWorker();
