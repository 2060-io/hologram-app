import { DidCommConnectionRecord } from '@credo-ts/didcomm'
import { MobileAgent } from '@src/services/agent/MobileAgent'
import { hasDisclosedFeatures, unblockConnection } from '@src/utils/connectionUtils'
import { useAgentActionQueue } from './AgentActionQueueProvider'
import { AgentActionType } from './actions/AgentAction'
import { QueryServiceFeaturesParameters } from './actions/types'

export const useUnblockConnection = () => {
  const { addAgentActionToQueue } = useAgentActionQueue()

  return async (agent: MobileAgent, connection: DidCommConnectionRecord) => {
    await unblockConnection(agent, connection)
    // The mediator drops the features answer of a peer that is blocked before it arrives
    if (hasDisclosedFeatures(connection)) return
    const parameters: QueryServiceFeaturesParameters = { connectionId: connection.id }
    addAgentActionToQueue({ type: AgentActionType.QueryServiceFeatures, parameters })
  }
}
