@whitespace
Feature: Line endings and white space
  This file has CRLF line endings, starts with a byte order mark
  and does not end with a new line.

	Scenario: Indented with tabs	
		Given a step indented with tabs	
		And a step with trailing spaces   
			"""
			doc string line one
			  line two
			"""

  Scenario Outline: Padded cells
    Given a <color> ball

    Examples:
      | color |
      |   	red  	|
      |   blue   |