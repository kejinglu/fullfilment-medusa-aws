import { ModuleProvider, Modules } from "@medusajs/framework/utils"

import WarehouseFulfillmentProviderService from "./service"

export default ModuleProvider(Modules.FULFILLMENT, {
  services: [WarehouseFulfillmentProviderService],
})
