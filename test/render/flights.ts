export const flightProgram = `root = List("Nonstop flights", [Section("JFK → SFO", @Each(rows,"f",
  Item(f.airline,null,f.airline_logo,[Tag(Format(f.price,"money",q.fare.currency), "Green",rows.price)],
    Detail(f.airline,f.flight_number,[Meta("Departure",f.departure_time,Icon("Clock","Blue")),Meta("Arrival",f.arrival_time),
      Meta("Duration",f.duration),Tags("Stops",[Tag(f.stops_detail,"Green")]),Meta("Emissions",f.co2_emissions,"Leaf"),
      Divider(),Link("Booking","Book flight",f.booking_url)]),[Open(f.booking_url)])), q.flights.date)], [Pin()], tile)
q = Query("mrscraper/google/flights",{body:{origin:"JFK",destination:"SFO",type:"OW",date:"2027-01-15",country:"us"}},{})
rows = @Filter(q.flights.flights,"stops","==",0)
tile = Tile("List",@Each(rows,"f",Entry(f.airline+" · "+f.departure_time+" – "+f.arrival_time,Tag(Format(f.price,"money",q.fare.currency),"Green",rows.price),f.flight_number,f.booking_url,f.airline_logo)))`;
