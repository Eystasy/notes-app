import { iconSvg, type IconName } from './lib/icons'

export const Icon = ({ name }: { name: IconName }) =>
  <span className="icon-wrap" dangerouslySetInnerHTML={{ __html: iconSvg(name) }} />
