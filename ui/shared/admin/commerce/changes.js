// Only a counter crosses page boundaries. Each page rechecks its own access
// and reloads its own query after an order or accounting action.
let current=0
module.exports={revision:()=>current,markChanged:()=>{current++}}
