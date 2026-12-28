/**
 * Интеграция «Памяти Валеры» в dsh-pet.
 *
 * dsh-pet вызывает recall() перед ответом модели и capture() после сохранения
 * реплики. Локальный журнал и отдельный Mnemon-store остаются прежними,
 * поэтому история не зависит от формата внутренней истории питомца.
 */
import { createAssistantMemory } from './valera-memory.js'

export const VALERA_PET_MEMORY_PROVIDER = 'valera'
export const VALERA_PET_MEMORY_NAME = 'Память Валеры'

export function createValeraIntegration({ registerProvider, memory, log } = {}) {
  if (typeof registerProvider !== 'function') throw new TypeError('registerProvider is required')
  const store = memory ?? createAssistantMemory()
  let disposed = false

  const provider = {
    id: VALERA_PET_MEMORY_PROVIDER,
    name: VALERA_PET_MEMORY_NAME,
    timeoutMs: 15000,
    recall(request) {
      try {
        // Вопрос ещё не записан в журнал: ищем по нему, не выдавая его за старую реплику.
        const query = typeof request?.userText === 'string' ? request.userText : ''
        const recalled = store.promptForQuery(query)
        if (!recalled) return request?.prepared
        const prepared = request.prepared ?? { system: '', history: [], userText: query }
        return { ...prepared, system: String(prepared.system ?? '') + '\n\n' + recalled }
      } catch (error) {
        // Память вспомогательная: сбой поиска не должен ломать разговор с Валерой.
        log?.warn?.('[valera] recall failed: ' + (error instanceof Error ? error.message : String(error)))
        return request?.prepared
      }
    },
    capture(turn) {
      try {
        const petId = typeof turn?.petId === 'string' && turn.petId !== '' ? turn.petId : 'main'
        const sessionId = 'dsh-pet:' + petId
        const ts = Number.isFinite(turn?.ts) ? turn.ts : Date.now()
        if (typeof turn?.userText === 'string') {
          store.remember({ role: 'user', text: turn.userText, sessionId, ts, eventKey: 'dsh-pet:' + petId + ':' + ts + ':user' })
        }
        if (typeof turn?.replyText === 'string') {
          store.remember({ role: 'assistant', text: turn.replyText, sessionId, ts: ts + 1, eventKey: 'dsh-pet:' + petId + ':' + ts + ':assistant' })
        }
      } catch (error) {
        log?.warn?.('[valera] capture failed: ' + (error instanceof Error ? error.message : String(error)))
      }
    },
  }

  const unregister = registerProvider(provider)
  try { log?.info?.('[valera] memory provider registered: ' + VALERA_PET_MEMORY_PROVIDER + ' (' + VALERA_PET_MEMORY_NAME + ')') } catch {}
  return {
    provider,
    memory: store,
    dispose() {
      if (disposed) return
      disposed = true
      try { unregister() } catch {}
      try { store.dispose() } catch {}
    },
  }
}
