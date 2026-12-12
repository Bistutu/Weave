import type { Change, Task, TaskBatch, TopicMoveGroup } from './model.ts'
import type { CommitTask, TaskWriteModule } from './taskHistoryReplay.ts'
import type { HistoryStep, TaskUndo, TaskWrite } from './taskUndo.ts'

type ReceiveTaskChange = (
  change: Change, action?: TaskUndo, text?: string, replay?: HistoryStep, published?: () => void,
) => Promise<void>

export function createTaskCommands(actions: TaskWriteModule, accept: ReceiveTaskChange) {
  const commit: CommitTask = async (request, inverse, feedback, replay, published) => {
    const change = await request(actions.taskWrites)
    const text = typeof feedback === 'function' ? feedback(actions, change) : feedback
    await accept(change, inverse(change, actions), text, replay, published)
    return change
  }

  return {
    commit,
    writeTask(task: Task, mutation: TaskWrite, replay?: HistoryStep) {
      const descendants = mutation.kind === 'delete' ? mutation.descendants : undefined
      return commit(
        writes => mutation.kind === 'delete' ? writes.deleteTask(task.id, task.version, descendants) : writes.mutateTask(task, mutation),
        change => actions.undoForMutation(mutation.kind, task, change, descendants),
        () => actions.taskFeedback(task, mutation, replay?.command), replay,
      )
    },
    writeTopicGroups(moves: TopicMoveGroup[], id: number, replay?: HistoryStep) {
      const count = moves.reduce((total, move) => total + move.tasks.length, 0)
      const text = replay?.command === 'undo' ? '已恢复原位置' : replay ? '已重做移动' : '已移动 ' + count + ' 个分支'
      return commit(writes => writes.moveTopicGroups(moves), change => actions.undoForGroupPlacement(id, change), text, replay)
    },
    addTasks(batch: TaskBatch, published?: () => void) {
      return commit(writes => writes.addTasks(batch), change => actions.undoForCreation(change, batch.requestId),
        undefined, undefined, published)
    },
  }
}
