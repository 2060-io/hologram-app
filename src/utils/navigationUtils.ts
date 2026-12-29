import { CommonActions, NavigationProp } from '@react-navigation/native'
import { NavigationStackParams } from '@src/components/Navigation/NavigationProps'

export const resetToHome = (navigation: NavigationProp<NavigationStackParams>) => {
  const params = navigation.getState().routes.find(({ name }) => name === 'Home')?.params
  navigation.dispatch(CommonActions.reset({ index: 0, routes: [{ name: 'Home', params }] }))
}
